import { DEFAULTS, type TurnoverThreshold } from "@/config/defaults";
import type { AggTrade } from "@/lib/chart/agg-delta";

const CFG = DEFAULTS.tape;

/** The parts of `DEFAULTS.tape` the tape reads. */
export interface TapeConfig extends TurnoverThreshold {
  mergeMs: number;
  keep: number;
  chartThresholdMult: number;
  fillWindowSec: number;
}

export type PrintSide = "buy" | "sell";

/** One row of the big-trade tape (PRD §8): same-side aggTrades merged within `mergeMs`. */
export interface Print {
  /** Stable key of the row: the first aggregate trade id of the merge. */
  id: number;
  /** Time of the first merged trade, exchange ms. */
  time: number;
  /** Volume-weighted price of the merged trades. */
  price: number;
  /** Σ p·q of the merged trades, USDT (`q` includes RPI trades, PRD §8). */
  usdt: number;
  /** Aggressor side: `m = true` (buyer was the maker) is a sell. */
  side: PrintSide;
  /** Decimals of the trade prices, so the merged price is shown at the symbol's precision. */
  decimals: number;
}

/** `max(minUsdt; turnoverMult × average 1m turnover over the hour)`; the floor alone while the turnover is unknown. */
export function turnoverThreshold(cfg: TurnoverThreshold, qvPerMin: number | null): number {
  return Math.max(cfg.minUsdt, qvPerMin !== null && qvPerMin > 0 ? cfg.turnoverMult * qvPerMin : 0);
}

const decimalsOf = (price: number): number => {
  const text = String(price);
  const dot = text.indexOf(".");
  return dot < 0 || text.includes("e") ? 0 : text.length - dot - 1;
};

interface OpenMerge {
  side: PrintSide;
  id: number;
  firstTime: number;
  usdt: number;
  qty: number;
  decimals: number;
  /** Set once the merge reached the threshold: it is a row of the tape (and maybe a circle) and is updated in place. */
  inTape: boolean;
  onChart: boolean;
}

interface Fill { time: number; price: number; usdt: number; sell: boolean; }

/**
 * The big-trade tape of one symbol (PRD §8 «Лента крупных сделок»). Every aggTrade goes in; trades of one side that
 * start within `mergeMs` of the first one of a run are merged into one print (a sweep through several levels is one
 * order). A print enters the tape once its sum reaches the threshold of that moment, and from then on grows in place
 * while trades still merge into it. Prints of `chartThresholdMult` thresholds or more are the chart's circles.
 * Also keeps the last `fillWindowSec` of trades, for how much of a Wall the aggressors filled.
 */
export class BigTradeTape {
  private qvPerMin: number | null = null;
  private open: OpenMerge | null = null;
  /** Newest first, at most `keep`. */
  private rowsList: Print[] = [];
  /** Oldest first, at most `keep`. */
  private bubbleList: Print[] = [];
  private readonly fills: Fill[] = [];
  private fillHead = 0;
  private newest = -Infinity;

  constructor(private readonly cfg: TapeConfig = CFG) {}

  /** Average 1m turnover of the symbol over the last hour, USDT (from the chart's closed candles). */
  setTurnover(qvPerMin: number | null): void {
    const before = this.threshold();
    this.qvPerMin = qvPerMin;
    const threshold = this.threshold();
    if (threshold <= before) return;
    // prints let in under the floor before the symbol's turnover was known are not «large» for it: they go
    const chart = this.chartThreshold();
    this.rowsList = this.rowsList.filter((p) => p.usdt >= threshold);
    this.bubbleList = this.bubbleList.filter((p) => p.usdt >= chart);
    if (this.open && this.open.usdt < threshold) this.open.inTape = false;
    if (this.open && this.open.usdt < chart) this.open.onChart = false;
  }

  threshold(): number {
    return turnoverThreshold(this.cfg, this.qvPerMin);
  }

  /** Threshold of a chart circle: `chartThresholdMult` tape thresholds. */
  chartThreshold(): number {
    return this.cfg.chartThresholdMult * this.threshold();
  }

  /** Feeds one aggTrade; true when the tape rows or the circles changed. */
  add(trade: AggTrade): boolean {
    const usdt = trade.price * trade.qty;
    if (!(usdt > 0)) return false;
    const side: PrintSide = trade.sellerAggressor ? "sell" : "buy";
    this.addFill(trade.time, trade.price, usdt, trade.sellerAggressor);
    const open = this.open;
    if (open && open.side === side && trade.time >= open.firstTime && trade.time - open.firstTime <= this.cfg.mergeMs) {
      open.usdt += usdt;
      open.qty += trade.qty;
      open.decimals = Math.max(open.decimals, decimalsOf(trade.price));
    } else {
      this.open = {
        side, id: trade.firstId, firstTime: trade.time, usdt, qty: trade.qty, decimals: decimalsOf(trade.price),
        inTape: false, onChart: false,
      };
    }
    return this.place(this.open!);
  }

  /** Tape rows, newest first. */
  rows(): readonly Print[] {
    return this.rowsList;
  }

  /** Chart circles, oldest first. */
  bubbles(): readonly Print[] {
    return this.bubbleList;
  }

  /**
   * USDT the aggressors filled over the last `fillWindowSec` at prices in `[from, to)`: sells for a bid Wall, buys for
   * an ask Wall. The window ends at `nowMs` (exchange clock) or at the newest trade if that is later; without `nowMs`
   * (a replayed recording, whose times are days old) at the newest trade.
   */
  filled(side: "bid" | "ask", from: number, to: number, nowMs = -Infinity): number {
    this.pruneFills(nowMs);
    const sell = side === "bid";
    let sum = 0;
    for (let i = this.fillHead; i < this.fills.length; i++) {
      const f = this.fills[i];
      if (f.sell === sell && f.price >= from && f.price < to) sum += f.usdt;
    }
    return sum;
  }

  /** The same sum over the trades of `[sinceMs, untilMs]` (exchange time), as far back as `fillWindowSec` reaches: did trades hit a Wall? */
  filledBetween(side: "bid" | "ask", from: number, to: number, sinceMs: number, untilMs: number): number {
    const sell = side === "bid";
    let sum = 0;
    for (let i = this.fillHead; i < this.fills.length; i++) {
      const f = this.fills[i];
      if (f.sell === sell && f.price >= from && f.price < to && f.time >= sinceMs && f.time <= untilMs) sum += f.usdt;
    }
    return sum;
  }

  private place(open: OpenMerge): boolean {
    if (!open.inTape) {
      if (open.usdt < this.threshold()) return false;
      open.inTape = true;
    }
    const print: Print = {
      id: open.id, time: open.firstTime, price: open.usdt / open.qty, usdt: open.usdt, side: open.side, decimals: open.decimals,
    };
    // a new object every time: the list and the row change identity, so React redraws exactly what grew
    if (this.rowsList[0]?.id === print.id) this.rowsList = [print, ...this.rowsList.slice(1)];
    else this.rowsList = [print, ...this.rowsList].slice(0, this.cfg.keep);
    if (open.onChart || open.usdt >= this.chartThreshold()) {
      if (open.onChart) this.bubbleList = [...this.bubbleList.slice(0, -1), print];
      else this.bubbleList = [...this.bubbleList, print].slice(-this.cfg.keep);
      open.onChart = true;
    }
    return true;
  }

  private addFill(time: number, price: number, usdt: number, sell: boolean): void {
    this.fills.push({ time, price, usdt, sell });
    if (time > this.newest) this.newest = time;
    // the window moves with every trade, so the buffer holds one minute whether or not anything reads it
    this.pruneFills();
  }

  private pruneFills(nowMs = -Infinity): void {
    const since = Math.max(this.newest, nowMs) - this.cfg.fillWindowSec * 1000;
    while (this.fillHead < this.fills.length && this.fills[this.fillHead].time <= since) this.fillHead++;
    // the array is cut once its dead head is half of it (amortised O(1)), not shifted on every trade
    if (this.fillHead > this.fills.length / 2) {
      this.fills.splice(0, this.fillHead);
      this.fillHead = 0;
    }
  }
}
