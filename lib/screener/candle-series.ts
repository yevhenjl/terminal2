import type { Candle } from "@/lib/types";

/** What a series needs from REST: nothing, the full history, or a short page to fill a gap (PRD §5 step 6). */
export type HistoryNeed = "none" | "full" | "repair";

/**
 * Closed candles plus the forming one of one symbol and timeframe, for the screener (PRD §10.3): REST history
 * from the warm-up and live candles from `<symbol>@kline_<tf>` merged by open time (the stream wins). Keeps the
 * newest `keep` closed candles. A gap in the stream (a reconnect lost a close) makes the series stale: it is not
 * warm until a short REST page fills the hole (`repair`), and live candles meanwhile wait to be merged.
 */
export class CandleSeries {
  private closedList: Candle[] = [];
  private formingCandle: Candle | null = null;
  /** Live candles that arrived before the history (or during a gap): merged when it comes. */
  private early: Candle[] = [];
  private seeded = false;
  private stale = false;
  /** Grows by one with every change of the closed list, so readers can cache what they derive from it. */
  version = 0;

  constructor(private readonly tfMs: number, private readonly keep: number) {}

  closed(): readonly Candle[] {
    return this.closedList;
  }

  forming(): Candle | null {
    return this.formingCandle;
  }

  /** True once the history is in, has no known gap and holds `need` closed candles. */
  warm(need: number): boolean {
    return this.seeded && !this.stale && this.closedList.length >= need;
  }

  isSeeded(): boolean {
    return this.seeded;
  }

  need(): HistoryNeed {
    return !this.seeded ? "full" : this.stale ? "repair" : "none";
  }

  /** The full REST history (closed and forming candles as `parseKlineRows` marks them). */
  seed(history: readonly Candle[]): void {
    const all = this.merge(history, []);
    this.closedList = all.filter((c) => c.closed).slice(-this.keep);
    const last = all.at(-1);
    this.formingCandle = last && !last.closed ? last : null;
    this.seeded = true;
    this.stale = false;
    this.version++;
  }

  /**
   * A short REST page after a gap: merged with what the series has and the live candles that came meanwhile.
   * Returns false when the page does not reach back to the known candles (a gap longer than the page): the
   * series then needs the full history.
   */
  repair(page: readonly Candle[]): boolean {
    const all = this.merge(page, this.closedList);
    const closed = all.filter((c) => c.closed);
    for (let i = 1; i < closed.length; i++) {
      if (closed[i].t !== closed[i - 1].t + this.tfMs) {
        this.reset();
        return false;
      }
    }
    this.closedList = closed.slice(-this.keep);
    const last = all.at(-1);
    this.formingCandle = last && !last.closed ? last : null;
    this.stale = false;
    this.version++;
    return true;
  }

  /** The stream went silent: the series needs a repair page, as after a gap. */
  expire(): void {
    if (this.seeded) this.stale = true;
  }

  /** Forgets everything: the next warm-up loads the full history again. */
  reset(): void {
    this.closedList = [];
    this.formingCandle = null;
    this.early = [];
    this.seeded = false;
    this.stale = false;
    this.version++;
  }

  /** A live kline. Returns false when it reveals a gap (the series went stale and needs a repair page). */
  apply(candle: Candle): boolean {
    if (!this.seeded || this.stale) {
      this.hold(candle);
      return true;
    }
    const last = this.closedList.at(-1);
    if (last && candle.t < last.t) return true; // late duplicate of an older candle
    if (last && candle.t === last.t) {
      if (candle.closed) {
        this.closedList[this.closedList.length - 1] = candle;
        this.version++;
      }
      return true; // a forming update of a candle that has closed here already is old news
    }
    if (last && candle.t !== last.t + this.tfMs) {
      // the close of `last.t + tf` never arrived: hold this candle until the gap is filled
      this.stale = true;
      this.hold(candle);
      return false;
    }
    if (!candle.closed) {
      this.formingCandle = candle;
      return true;
    }
    this.closedList.push(candle);
    if (this.closedList.length > this.keep) this.closedList.shift();
    if (this.formingCandle && this.formingCandle.t <= candle.t) this.formingCandle = null;
    this.version++;
    return true;
  }

  private hold(candle: Candle): void {
    const i = this.early.findIndex((c) => c.t === candle.t);
    if (i >= 0) this.early[i] = candle;
    else this.early.push(candle);
    if (this.early.length > 8) this.early.shift();
  }

  /** REST rows, the candles already held and the live ones that waited, by open time; the stream wins. */
  private merge(rest: readonly Candle[], known: readonly Candle[]): Candle[] {
    const byT = new Map<number, Candle>();
    for (const c of known) byT.set(c.t, c);
    for (const c of rest) {
      const had = byT.get(c.t);
      if (!had || !had.closed) byT.set(c.t, c);
    }
    for (const c of this.early) {
      const had = byT.get(c.t);
      if (!had || c.closed || !had.closed) byT.set(c.t, c); // a live forming update never replaces a closed candle
    }
    this.early = [];
    return [...byT.values()].sort((a, b) => a.t - b.t);
  }
}
