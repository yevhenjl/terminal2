import { DEFAULTS } from "@/config/defaults";
import { SpreadMedian } from "@/lib/rating/spread-median";

const CFG = DEFAULTS.hints;

export interface SpreadReading {
  bps: number;
  medianBps: number;
}

/**
 * Spread of the chart's symbol against its own last hour, for H19. `<symbol>@bookTicker` sends every change, many a
 * second, so a second counts with the narrowest spread it had: a quote that flickers away for a few milliseconds is not
 * a wide spread. The history of a symbol is kept while the trader looks at another one.
 */
export class SpreadWatch {
  private readonly history = new SpreadMedian(CFG.spread.medianMin * 60_000);
  private symbol = "";
  /** Spread in force now, and the narrowest since the last second was closed; null while nothing is known. */
  private last: number | null = null;
  private narrowest = Infinity;
  /** The last closed second. */
  private second: { at: number; bps: number | null } = { at: -Infinity, bps: null };
  /** The first second after a gap began with whatever quote came first: it does not count. */
  private partial = true;

  tick(symbol: string, bps: number): void {
    if (symbol !== this.symbol) this.lost();
    this.symbol = symbol;
    this.last = bps;
    this.narrowest = Math.min(this.narrowest, bps);
  }

  /** The stream is gone: its last quote says nothing about now. */
  lost(): void {
    this.last = null;
    this.narrowest = Infinity;
    this.second = { at: -Infinity, bps: null };
    this.partial = true;
  }

  /** Called once a second (`now`: our clock, ms); null until the spread and enough of its history are known. */
  read(symbol: string, now: number): SpreadReading | null {
    if (symbol !== this.symbol || this.last === null) return null;
    // the rules also run at once on a candle close: that is not another second
    if (now - this.second.at >= CFG.evalThrottleMs / 2) {
      if (!this.partial) this.history.add(symbol, now, this.narrowest);
      this.second = { at: now, bps: this.partial ? null : this.narrowest };
      this.partial = false;
      this.narrowest = this.last;
    }
    const medianBps = this.history.count(symbol) < CFG.spread.minSamples ? null : this.history.median(symbol, now);
    return this.second.bps === null || medianBps === null ? null : { bps: this.second.bps, medianBps };
  }

  /** Forgets what has left the hour, of every symbol. */
  prune(now: number): void {
    this.history.pruneAll(now);
  }
}
