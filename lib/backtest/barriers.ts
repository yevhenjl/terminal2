import { DEFAULTS } from "@/config/defaults";
import { atrWilder } from "@/lib/indicators/core";
import type { BacktestParams, BacktestTrade, Candle, Side } from "@/lib/types";
import type { Minutes } from "./history";
import { BAR_MS, costOf } from "./params";
import { joined } from "./replay";

const MIN_MS = 60_000;
const ATR_PERIOD = DEFAULTS.screener.breakout.atrPeriod;
const HISTORY_5M = DEFAULTS.warmup.limits["5m"];

export interface Entry {
  event: string;
  side: Side;
  /** When the Signal came, UTC ms. */
  signalTs: number;
  /** Breakout Strength at that moment. */
  strength: number | null;
}

/** Why a Signal gave no trade: the history ends before the trade does, minutes of it are missing, or a new coin has no ATR₅ yet. */
export type Skip = "unfinished" | "hole" | "noAtr";
export type Barriers = Pick<BacktestParams, "kTp" | "kSl" | "horizonBars" | "feeBps" | "slippageBps">;

/**
 * Triple barrier (PRD §12.3) over the 1m candles of one symbol. Entry at the open of the first 5m candle that does not open
 * before the Signal; take and stop at k·ATR₅ of the closed 5m candles from it, the time limit at the close of the last of
 * `horizonBars` 5m candles. A minute that reaches both barriers counts as the stop. A minute that opens beyond the stop
 * closes the trade at its open. Every trade stands alone, also next to another one of the same coin.
 */
export class BarrierSimulator {
  private readonly bars: Candle[] = [];
  /** Open time of a minute → its index. */
  private readonly index = new Map<number, number>();
  private readonly atrs = new Map<number, number | null>();

  constructor(private readonly minutes: Minutes) {
    const { t } = minutes;
    for (let i = 0; i < t.length; i++) {
      this.index.set(t[i], i);
      const start = Math.floor(t[i] / BAR_MS) * BAR_MS;
      const minute = { t: t[i], o: minutes.o[i], h: minutes.h[i], l: minutes.l[i], c: minutes.c[i], v: 0, qv: 0, takerBuyQv: 0, trades: 0, closed: true };
      const last = this.bars.at(-1);
      if (last?.t === start) this.bars[this.bars.length - 1] = joined(last, minute, start, true);
      else this.bars.push({ ...minute, t: start });
    }
  }

  trade(symbol: string, { event, side, signalTs, strength }: Entry, params: Barriers): Omit<BacktestTrade, "runId"> | Skip {
    const { t, o, h, l, c } = this.minutes;
    const entryTs = Math.ceil(signalTs / BAR_MS) * BAR_MS;
    const end = entryTs + params.horizonBars * BAR_MS;
    if (t.length === 0 || t[t.length - 1] + MIN_MS < end) return "unfinished";
    const first = this.index.get(entryTs);
    // the whole time of the trade must be there, also for one that would have closed before the hole: to drop only those
    // that did not would favour the quick ones
    if (first === undefined || t[first + (end - entryTs) / MIN_MS - 1] !== end - MIN_MS) return "hole";
    const atr = this.atr(entryTs);
    if (atr === null) return "noAtr";
    const d = side === "long" ? 1 : -1;
    const entry = o[first];
    const take = entry + d * params.kTp * atr;
    const stop = entry - d * params.kSl * atr;
    const closed = (at: number, exit: number, outcome: 1 | 0 | -1): Omit<BacktestTrade, "runId"> => ({
      symbol, event, side, signalTs, entryTs, entry, exitTs: t[at] + MIN_MS, exit, atr, outcome, strength,
      r: (d * (exit - entry) - costOf(params) * entry) / (params.kSl * atr),
    });
    for (let i = first; ; i++) {
      if (d * ((side === "long" ? l[i] : h[i]) - stop) <= 0) return closed(i, d * (o[i] - stop) < 0 ? o[i] : stop, -1);
      if (d * ((side === "long" ? h[i] : l[i]) - take) >= 0) return closed(i, take, 1);
      if (t[i] + MIN_MS === end) return closed(i, c[i], 0);
    }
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

/** p* of a trade (PRD §12.3): the share of takes at which its costs are earned back; ½ + c / 2k·ATR₅ for equal barriers. */
export const breakEven = ({ entry, atr }: Pick<BacktestTrade, "entry" | "atr">, params: Barriers): number =>
  (params.kSl * atr + costOf(params) * entry) / ((params.kTp + params.kSl) * atr);
