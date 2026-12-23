import { DEFAULTS } from "@/config/defaults";
import type { BacktestBaseline, Side } from "@/lib/types";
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

  /** Null with too few days to tell. */
  get error(): number | null {
    const g = this.days.size;
    if (g < MIN_DAYS) return null;
    let squares = 0;
    for (const day of this.days.values()) squares += (day.sum - day.n * this.mean) ** 2;
    return Math.sqrt((squares * g) / (g - 1)) / this.n;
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
