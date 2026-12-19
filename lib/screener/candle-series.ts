import type { Candle } from "@/lib/types";

/**
 * Closed candles plus the forming one of one symbol and timeframe, for the screener (PRD §10.3): REST history
 * from the warm-up and live candles from `<symbol>@kline_<tf>` merged by open time (the stream wins). Keeps the
 * newest `keep` closed candles. A gap in the closed candles (a reconnect lost some) makes the series cold again,
 * so the warm-up loads it afresh.
 */
export class CandleSeries {
  private closedList: Candle[] = [];
  private formingCandle: Candle | null = null;
  /** Live candles that arrived before the history: merged when it comes. */
  private early: Candle[] = [];
  private seeded = false;
  /** Grows by one with every change of the closed list, so readers can cache what they derive from it. */
  version = 0;

  constructor(private readonly tfMs: number, private readonly keep: number) {}

  closed(): readonly Candle[] {
    return this.closedList;
  }

  forming(): Candle | null {
    return this.formingCandle;
  }

  /** True once the history is in and holds `need` closed candles. */
  warm(need: number): boolean {
    return this.seeded && this.closedList.length >= need;
  }

  isSeeded(): boolean {
    return this.seeded;
  }

  /** The REST history (closed and forming candles as `parseKlineRows` marks them). */
  seed(history: readonly Candle[]): void {
    const byT = new Map<number, Candle>();
    for (const c of history) byT.set(c.t, c);
    for (const c of this.early) byT.set(c.t, c); // the stream is newer than REST
    this.early = [];
    const all = [...byT.values()].sort((a, b) => a.t - b.t);
    this.closedList = all.filter((c) => c.closed).slice(-this.keep);
    const last = all.at(-1);
    this.formingCandle = last && !last.closed ? last : null;
    this.seeded = true;
    this.version++;
  }

  /** Forgets everything: the next warm-up loads the history again. */
  reset(): void {
    this.closedList = [];
    this.formingCandle = null;
    this.early = [];
    this.seeded = false;
    this.version++;
  }

  /** A live kline. Returns false when it reveals a gap (the series went cold and must be loaded again). */
  apply(candle: Candle): boolean {
    if (!this.seeded) {
      const i = this.early.findIndex((c) => c.t === candle.t);
      if (i >= 0) this.early[i] = candle;
      else this.early.push(candle);
      if (this.early.length > 4) this.early.shift();
      return true;
    }
    const last = this.closedList.at(-1);
    if (last && candle.t < last.t) return true; // late duplicate of an older candle
    if (!candle.closed) {
      if (last && candle.t === last.t) return true; // the closed version is already here
      if (last && candle.t > last.t + 2 * this.tfMs) return this.gap();
      this.formingCandle = candle;
      return true;
    }
    if (last && candle.t === last.t) {
      this.closedList[this.closedList.length - 1] = candle;
    } else {
      if (last && candle.t !== last.t + this.tfMs) return this.gap();
      this.closedList.push(candle);
      if (this.closedList.length > this.keep) this.closedList.shift();
    }
    if (this.formingCandle && this.formingCandle.t <= candle.t) this.formingCandle = null;
    this.version++;
    return true;
  }

  private gap(): false {
    this.reset();
    return false;
  }
}
