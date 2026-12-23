import { compare as byRank } from "@/lib/rating/ranking";
import { rateSymbol } from "@/lib/rating/rating-engine";
import { hourOfDayProfile } from "@/lib/indicators/scalp";
import { DEFAULTS } from "@/config/defaults";
import type { BacktestParams, Candle, Side } from "@/lib/types";
import type { Benchmark } from "./benchmark";
import type { BarMoment } from "./replay";

const CFG = DEFAULTS.rating;
const DAY_MS = 86_400_000;
const HOUR_BARS_MS = CFG.hourBars * 5 * 60_000;

export interface Rated {
  symbol: string;
  sr: number;
  eff: number;
  turnover: number;
  side: Side;
}

/**
 * SR of one symbol at the opens of 5m candles (PRD §10.6), with the live formula. What history lacks is unknown to it, as it
 * would be live: no spread, no funding, no Reversal Setup. The smoothing over recalculations 5 seconds apart is left out: it
 * is over long before the next candle.
 */
export class SymbolRating {
  private profile: { day: number; hours: (number | null)[] } | null = null;

  constructor(
    private readonly symbol: string, private readonly hourly: readonly Candle[], private readonly bench: Benchmark | null,
    private readonly params: Pick<BacktestParams, "rating" | "feeBps">,
  ) {}

  /** Null when the coin has no rating at that moment. */
  at({ t, inUniverse, turnover, candles5m, signal, oiChangePct }: BarMoment): Rated | null {
    if (!inUniverse || !candles5m) return null;
    const { rating, feeBps } = this.params;
    const rated = rateSymbol({
      symbol: this.symbol, candles: candles5m, quoteVol24h: turnover, spreadBps: null, signal, reversalSide: null,
      todMean: (windowEnd) => this.hours(t)[new Date(windowEnd - HOUR_BARS_MS / 2).getUTCHours()],
      funding8hPct: null, fundingInMin: null, oiChangePct, benchByT: this.bench?.closes5m ?? null,
    }, { ...rating, takerFeeBps: feeBps });
    return rated && { symbol: this.symbol, sr: rated.row.srRaw, eff: rated.eff, turnover, side: rated.row.side };
  }

  /** The profile of the UTC day, from the 14 days before it: live it is loaded once a day. */
  private hours(t: number): (number | null)[] {
    const day = Math.floor(t / DAY_MS) * DAY_MS;
    if (this.profile?.day !== day) {
      this.profile = { day, hours: hourOfDayProfile(this.hourly.filter((c) => c.t < day), day - CFG.todDays * DAY_MS) };
    }
    return this.profile.hours;
  }
}

/** The first `size` coins by SR of every moment, whatever order the symbols come in. */
export class TopLists<T extends Rated> {
  private readonly lists = new Map<number, T[]>();

  constructor(private readonly size: number) {}

  /** Puts a coin into the list of `t` if it belongs there; `make` is called only then. */
  offer(t: number, rated: Rated, make: () => T): void {
    const list = this.lists.get(t) ?? [];
    this.lists.set(t, list);
    const row = (r: Rated) => ({ ...r, srRaw: r.sr });
    const before = list.findIndex((other) => byRank(row(rated), row(other)) < 0);
    const at = before < 0 ? list.length : before;
    if (at >= this.size) return;
    list.splice(at, 0, make());
    if (list.length > this.size) list.pop();
  }

  *all(): Generator<T> {
    for (const list of this.lists.values()) yield* list;
  }
}
