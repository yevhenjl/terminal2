import { minutePath } from "@/lib/screener/minute-path";
import type { Minutes } from "./history";
import { BAR_MS } from "./params";

const MIN_MS = 60_000;
const BAR_MIN = BAR_MS / MIN_MS;

/** BTC next to the symbol that is replayed: the 5m closes for β and RS₁ₕ, and its change over 5 minutes for H20. */
export class Benchmark {
  /** By the open time of the candle. A closed candle of the symbol only ever finds one that closed with it. */
  readonly closes5m = new Map<number, number>();
  private readonly index = new Map<number, number>();

  constructor(private readonly minutes: Minutes) {
    const { t, c } = minutes;
    for (let i = 0; i < t.length; i++) {
      this.index.set(t[i], i);
      this.closes5m.set(Math.floor(t[i] / BAR_MS) * BAR_MS, c[i]);
    }
  }

  /** Change over five minutes at a point of the path of the minute `t`, %; null when a minute is missing. */
  change5mPct(t: number, point: number): number | null {
    const i = this.index.get(t);
    if (i === undefined || i < BAR_MIN || this.minutes.t[i - BAR_MIN] !== t - BAR_MS) return null;
    return (this.price(i, point) / this.price(i - BAR_MIN, point) - 1) * 100;
  }

  private price(i: number, point: number): number {
    const { o, h, l, c } = this.minutes;
    return minutePath({ o: o[i], h: h[i], l: l[i], c: c[i] })[point].price;
  }
}
