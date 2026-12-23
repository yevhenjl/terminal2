import { DEFAULTS } from "@/config/defaults";
import { atrWilder } from "@/lib/indicators/core";
import type { BacktestParams, BacktestTrade, Candle, Side } from "@/lib/types";
import type { Minutes } from "./history";
import { BAR_MS, costOf } from "./params";
import { joined } from "./series";

const MIN_MS = 60_000;
const BAR_MIN = BAR_MS / MIN_MS;
const ATR_PERIOD = DEFAULTS.screener.breakout.atrPeriod;
const HISTORY_5M = DEFAULTS.warmup.limits["5m"];
const FILL_MIN = DEFAULTS.backtest.makerFillBars;
/** A barrier that was not reached. */
const NEVER = 0x7fffffff;

export interface Entry {
  event: string;
  side: Side;
  /** When the event came, UTC ms. */
  signalTs: number;
  /** Its score at that moment: Breakout Strength, or SR of `ratingTop`. */
  strength: number | null;
}

/**
 * Why an event gave no trade: the history ends before the trade does, minutes of it are missing, a new coin has no ATR₅ yet,
 * or the price did not come to the limit order.
 */
export type Skip = "unfinished" | "hole" | "noAtr" | "unfilled";
export type Barriers = Pick<BacktestParams, "kTp" | "kSl" | "horizonBars" | "execution" | "feeBps" | "makerFeeBps" | "slippageBps">;

/** What came of one entry with each of the simulator's variants. */
export interface Outcomes {
  /** R after costs; NaN where the limit order was not filled. */
  r: Float32Array;
  outcome: Int8Array;
}

interface Exit {
  at: number;
  price: number;
  outcome: 1 | 0 | -1;
}

/**
 * Triple barrier (PRD §12.3) over the 1m candles of one symbol. Entry at the open of the first 5m candle that does not open
 * before the event; take and stop at k·ATR₅ of the closed 5m candles from it, the time limit at the close of the last of
 * `horizonBars` 5m candles. A minute that reaches both barriers counts as the stop. A minute that opens beyond the stop
 * closes the trade at its open. Every trade stands alone, also next to another one of the same coin.
 *
 * `makerEntry` leaves a limit order at that open instead: it is filled when the price goes through it (a mere touch leaves an
 * order in the queue) within `makerFillBars` 1m candles, else there is no trade. Of the minute that filled it only the close
 * can prove a take, because its best price may have come before the fill; the time limit stays that of the taker's trade.
 *
 * The variants are looked at together: an event counts for all of them only when the longest one has its whole time in the
 * history, so that they are compared on the same events.
 */
export class BarrierSimulator {
  private readonly bars: Candle[] = [];
  /** Open time of a minute → its index. */
  private readonly index = new Map<number, number>();
  private readonly atrs = new Map<number, number | null>();
  private readonly horizonMin: number;
  /** The distances of the barriers in ATR₅, ascending, and the minute that reached each. */
  private readonly takes: number[];
  private readonly stops: number[];
  private readonly takeAt: Int32Array;
  private readonly stopAt: Int32Array;
  private readonly plan: { maker: boolean; take: number; stop: number; minutes: number; kTp: number; kSl: number; cost: number }[];

  constructor(private readonly minutes: Minutes, variants: readonly Barriers[]) {
    const { t } = minutes;
    for (let i = 0; i < t.length; i++) {
      this.index.set(t[i], i);
      const start = Math.floor(t[i] / BAR_MS) * BAR_MS;
      const minute = { t: t[i], o: minutes.o[i], h: minutes.h[i], l: minutes.l[i], c: minutes.c[i], v: 0, qv: 0, takerBuyQv: 0, trades: 0, closed: true };
      const last = this.bars.at(-1);
      if (last?.t === start) this.bars[this.bars.length - 1] = joined(last, minute, start, true);
      else this.bars.push({ ...minute, t: start });
    }
    const ascending = (list: number[]) => [...new Set(list)].sort((a, b) => a - b);
    this.takes = ascending(variants.map((v) => v.kTp));
    this.stops = ascending(variants.map((v) => v.kSl));
    this.takeAt = new Int32Array(this.takes.length);
    this.stopAt = new Int32Array(this.stops.length);
    this.horizonMin = Math.max(...variants.map((v) => v.horizonBars)) * BAR_MIN;
    this.plan = variants.map((v) => ({
      maker: v.execution === "makerEntry", take: this.takes.indexOf(v.kTp), stop: this.stops.indexOf(v.kSl),
      minutes: v.horizonBars * BAR_MIN, kTp: v.kTp, kSl: v.kSl, cost: costOf(v),
    }));
  }

  /** The trade of an event with the first variant. */
  trade(symbol: string, { event, side, signalTs, strength }: Entry): Omit<BacktestTrade, "runId"> | Skip {
    const start = this.start(entryTimeOf(signalTs));
    if (typeof start === "string") return start;
    const { first, atr } = start;
    const [variant] = this.plan;
    const from = variant.maker ? this.fill(first, side) : first;
    if (from === null) return "unfilled";
    const { t, o } = this.minutes;
    this.walk(first, from, side, atr, variant.maker);
    const { at, price, outcome } = this.exit(variant, first, side, atr);
    return {
      symbol, event, side, signalTs, entryTs: t[from], entry: o[first], exitTs: t[at] + MIN_MS, exit: price, atr, outcome, strength,
      r: this.r(variant, first, side, atr, price),
    };
  }

  /** What an entry at `entryTs`, the open of a 5m candle, gives with every variant, into `out`; else why there is none. */
  outcomes(entryTs: number, side: Side, out: Outcomes): Exclude<Skip, "unfilled"> | null {
    const start = this.start(entryTs);
    if (typeof start === "string") return start;
    const { first, atr } = start;
    for (const maker of [false, true]) {
      if (!this.plan.some((v) => v.maker === maker)) continue;
      const from = maker ? this.fill(first, side) : first;
      if (from !== null) this.walk(first, from, side, atr, maker);
      this.plan.forEach((variant, i) => {
        if (variant.maker !== maker) return;
        const exit = from === null ? null : this.exit(variant, first, side, atr);
        out.r[i] = exit ? this.r(variant, first, side, atr, exit.price) : NaN;
        out.outcome[i] = exit?.outcome ?? 0;
      });
    }
    return null;
  }

  /** Costs of the first variant's trade at `entryTs` in R; null when there is no such entry. */
  costR(entryTs: number): number | null {
    const start = this.start(entryTs);
    if (typeof start === "string") return null;
    const [{ cost, kSl }] = this.plan;
    return (cost * this.minutes.o[start.first]) / (kSl * start.atr);
  }

  private start(entryTs: number): { first: number; atr: number } | Exclude<Skip, "unfilled"> {
    const { t } = this.minutes;
    const end = entryTs + this.horizonMin * MIN_MS;
    if (t.length === 0 || t[t.length - 1] + MIN_MS < end) return "unfinished";
    const first = this.index.get(entryTs);
    // the whole time of the trade must be there, also for one that would have closed before the hole: to drop only those
    // that did not would favour the quick ones
    if (first === undefined || t[first + this.horizonMin - 1] !== end - MIN_MS) return "hole";
    const atr = this.atr(entryTs);
    return atr === null ? "noAtr" : { first, atr };
  }

  /** The minute in which the price goes through a limit order at the open of `first`. */
  private fill(first: number, side: Side): number | null {
    const { o, h, l } = this.minutes;
    for (let i = first; i < first + FILL_MIN; i++) if (side === "long" ? l[i] < o[first] : h[i] > o[first]) return i;
    return null;
  }

  /** Finds the minute that reaches each barrier of an entry at the open of `first`, held from the minute `from` on. */
  private walk(first: number, from: number, side: Side, atr: number, maker: boolean): void {
    const { o, h, l, c } = this.minutes;
    const { takes, stops, takeAt, stopAt } = this;
    const d = side === "long" ? 1 : -1;
    const entry = o[first];
    const [best, worst] = side === "long" ? [h, l] : [l, h];
    takeAt.fill(NEVER);
    stopAt.fill(NEVER);
    let take = 0;
    let stop = 0;
    for (let i = from; i < first + this.horizonMin && (take < takes.length || stop < stops.length); i++) {
      while (stop < stops.length && d * (worst[i] - (entry - d * stops[stop] * atr)) <= 0) stopAt[stop++] = i;
      const reached = maker && i === from ? c[i] : best[i];
      while (take < takes.length && d * (reached - (entry + d * takes[take] * atr)) >= 0) takeAt[take++] = i;
    }
  }

  private exit({ take, stop, minutes, kTp, kSl }: (typeof this.plan)[number], first: number, side: Side, atr: number): Exit {
    const { o, c } = this.minutes;
    const d = side === "long" ? 1 : -1;
    const last = first + minutes - 1;
    const stopped = this.stopAt[stop];
    const taken = this.takeAt[take];
    if (stopped <= last && stopped <= taken) {
      const price = o[first] - d * kSl * atr;
      return { at: stopped, price: d * (o[stopped] - price) < 0 ? o[stopped] : price, outcome: -1 };
    }
    return taken <= last ? { at: taken, price: o[first] + d * kTp * atr, outcome: 1 } : { at: last, price: c[last], outcome: 0 };
  }

  private r({ kSl, cost }: (typeof this.plan)[number], first: number, side: Side, atr: number, exit: number): number {
    const entry = this.minutes.o[first];
    return ((side === "long" ? 1 : -1) * (exit - entry) - cost * entry) / (kSl * atr);
  }

  /** ATR₅ as the screener would have it at `t`: Wilder's over the last 300 closed 5m candles. */
  private atr(t: number): number | null {
    let atr = this.atrs.get(t);
    if (atr === undefined) {
      let to = this.bars.length;
      // binary search for the first candle that is not closed by `t`
      for (let from = 0; from < to;) {
        const mid = (from + to) >> 1;
        if (this.bars[mid].t + BAR_MS <= t) from = mid + 1;
        else to = mid;
      }
      atr = atrWilder(this.bars.slice(Math.max(0, to - HISTORY_5M), to), ATR_PERIOD).at(-1) || null;
      this.atrs.set(t, atr);
    }
    return atr;
  }
}

/** The open of the first 5m candle that does not open before `signalTs`. */
export const entryTimeOf = (signalTs: number): number => Math.ceil(signalTs / BAR_MS) * BAR_MS;

/** p* of a trade (PRD §12.3): the share of takes at which its costs are earned back; ½ + c / 2k·ATR₅ for equal barriers. */
export const breakEven = ({ entry, atr }: Pick<BacktestTrade, "entry" | "atr">, params: Barriers): number =>
  (params.kSl * atr + costOf(params) * entry) / ((params.kTp + params.kSl) * atr);
