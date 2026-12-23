import type { Candle } from "@/lib/types";

/** `later` put onto `base`: one candle of both. */
export const joined = (base: Candle | null, later: Candle, t: number, closed: boolean): Candle =>
  base === null
    ? { ...later, t, closed }
    : {
      t, o: base.o, h: Math.max(base.h, later.h), l: Math.min(base.l, later.l), c: later.c, v: base.v + later.v, qv: base.qv + later.qv,
      takerBuyQv: base.takerBuyQv + later.takerBuyQv, trades: base.trades + later.trades, closed,
    };

/** The last `keep` closed candles of a timeframe as the screener would hold them, and the forming one, from the minutes. */
export class CandleSeries {
  /** A new array with every close. */
  closed: readonly Candle[] = [];
  private current: Candle | null = null;
  private start = 0;

  constructor(private readonly tfMs: number, private readonly keep: number) {}

  /** A minute opens: the candle before it closes when the minute belongs to the next one. */
  open(minuteT: number): void {
    const start = Math.floor(minuteT / this.tfMs) * this.tfMs;
    if (start === this.start) return;
    if (this.current) this.closed = [...this.closed.slice(1 - this.keep), { ...this.current, closed: true }];
    this.start = start;
    this.current = null;
  }

  add(minute: Candle): void {
    this.current = joined(this.current, minute, this.start, false);
  }

  /** The forming candle with the part of the minute that has passed. */
  forming(part: Candle): Candle {
    return joined(this.current, part, this.start, false);
  }

  warm(): boolean {
    return this.closed.length >= this.keep;
  }
}
