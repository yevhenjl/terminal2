import { DEFAULTS } from "@/config/defaults";
import type { BacktestBaseline, RatingCalibrationStats, Side } from "@/lib/types";
import type { Outcomes } from "./barriers";
import type { Baseline } from "./baseline";

const DAY_MS = 86_400_000;
const MIN_DAYS = DEFAULTS.backtest.minErrorDays;

/** An event with what every variant of the simulator made of it. */
export interface Sample {
  event: string;
  side: Side;
  entryTs: number;
  outcomes: Outcomes;
  /** The coin itself is in the baseline of that moment. */
  inBaseline: boolean;
}

export interface VariantStats {
  n: number;
  hitRate: number;
  avgR: number;
  seR: number | null;
  baseline: BacktestBaseline | null;
}

/**
 * Average and its standard error. Trades of one day overlap and share the market's moves, so the days are taken as the
 * independent draws (cluster-robust error); counting every trade as one would call chance a finding.
 */
export class DailyMean {
  private n = 0;
  private sum = 0;
  private readonly days = new Map<number, { n: number; sum: number }>();

  add(t: number, x: number): void {
    this.n++;
    this.sum += x;
    const key = Math.floor(t / DAY_MS);
    const day = this.days.get(key);
    if (day) {
      day.n++;
      day.sum += x;
    } else this.days.set(key, { n: 1, sum: x });
  }

  get count(): number {
    return this.n;
  }

  get mean(): number {
    return this.sum / this.n;
  }

  /**
   * How much larger this average is than another one over the same days, and the error of that: what a day does to both
   * averages is taken together, or two choices from the same trades would look less alike than they are.
   */
  minus(other: DailyMean): { mean: number; error: number | null } {
    const days = new Set([...this.days.keys(), ...other.days.keys()]);
    const mean = this.mean - other.mean;
    if (days.size < MIN_DAYS || !(this.n > 0 && other.n > 0)) return { mean, error: null };
    const pull = (of: DailyMean, day: number) => {
      const found = of.days.get(day);
      return found ? (found.sum - found.n * of.mean) / of.n : 0;
    };
    let squares = 0;
    for (const day of days) squares += (pull(this, day) - pull(other, day)) ** 2;
    return { mean, error: Math.sqrt((squares * days.size) / (days.size - 1)) };
  }

  /** Null with too few days to tell. */
  get error(): number | null {
    const g = this.days.size;
    if (g < MIN_DAYS) return null;
    let squares = 0;
    for (const day of this.days.values()) squares += (day.sum - day.n * this.mean) ** 2;
    return Math.sqrt((squares * g) / (g - 1)) / this.n;
  }
}

/** Averages of some trades, after and before costs. */
export class TradeStats {
  readonly net = new DailyMean();
  private readonly gross = new DailyMean();
  private takes = 0;

  add(t: number, netR: number, costR: number, take: boolean): void {
    this.net.add(t, netR);
    this.gross.add(t, netR + costR);
    if (take) this.takes++;
  }

  get value(): RatingCalibrationStats {
    const { net, gross, takes } = this;
    if (net.count === 0) return { n: 0, hitRate: 0, avgR: 0, seR: null, grossR: 0, grossSeR: null };
    return { n: net.count, hitRate: takes / net.count, avgR: net.mean, seR: net.error, grossR: gross.mean, grossSeR: gross.error };
  }
}

/** The events of one type with one variant, next to the baseline; null when no trade came of them. */
export function compare(samples: readonly Sample[], variant: number, baseline: Baseline | null): VariantStats | null {
  const own = new DailyMean();
  const compared = new DailyMean();
  const edge = new DailyMean();
  let takes = 0;
  for (const { side, entryTs, outcomes, inBaseline } of samples) {
    const r = outcomes.r[variant];
    if (Number.isNaN(r)) continue;
    own.add(entryTs, r);
    if (outcomes.outcome[variant] === 1) takes++;
    const others = baseline?.others(entryTs, side, variant, inBaseline ? r : null) ?? null;
    if (others === null) continue;
    compared.add(entryTs, others);
    edge.add(entryTs, r - others);
  }
  if (own.count === 0) return null;
  return {
    n: own.count, hitRate: takes / own.count, avgR: own.mean, seR: own.error,
    baseline: edge.count === 0 ? null : { n: edge.count, avgR: compared.mean, edgeR: edge.mean, edgeSeR: edge.error },
  };
}
