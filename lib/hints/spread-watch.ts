import { DEFAULTS } from "@/config/defaults";
import { spreadBps } from "@/lib/exchange/binance/all-market";
import { SpreadMedian } from "@/lib/rating/spread-median";
import { isWideSpread } from "./rules";

const CFG = DEFAULTS.hints;

export interface SpreadReading {
  bps: number;
  medianBps: number;
  /** The same spread in ticks of the symbol; null while its tickSize is unknown. */
  ticks: number | null;
  /** Seconds in a row the spread has been wide enough for H19. */
  wideSec: number;
}

interface Spread {
  bps: number;
  /** Ask minus bid, in price. */
  width: number;
}

/**
 * Spread of the chart's symbol against its own last hour, for H19. `<symbol>@bookTicker` sends every change, many a
 * second, so a second counts with the narrowest spread it had: a quote that flickers away for a few milliseconds is not
 * a wide spread. A second without a quote means that nothing changed or that the stream hangs: it counts towards `wideSec`
 * only once the next quote is there, and a longer silence starts the count over. The history of a symbol is kept while the trader looks at another one.
 */
export class SpreadWatch {
  private readonly history = new SpreadMedian(CFG.spread.medianMin * 60_000);
  private symbol = "";
  /** Spread in force now, and the narrowest since the last second was closed; null while nothing is known. */
  private last: Spread | null = null;
  private narrowest: Spread | null = null;
  /** The last closed second. */
  private second: { at: number; spread: Spread | null } = { at: -Infinity, spread: null };
  /** The first second after a gap began with whatever quote came first: it does not count. */
  private partial = true;
  /** A quote came since the last second was closed. */
  private quoted = false;
  private wideSec = 0;
  /** Wide seconds without a quote, not counted yet. */
  private silentSec = 0;

  tick(symbol: string, bid: number, ask: number): void {
    if (symbol !== this.symbol) this.lost();
    this.symbol = symbol;
    this.quoted = true;
    this.last = { bps: spreadBps(bid, ask), width: ask - bid };
    if (this.narrowest === null || this.last.bps < this.narrowest.bps) this.narrowest = this.last;
  }

  /** The stream is gone: its last quote says nothing about now. */
  lost(): void {
    this.last = null;
    this.narrowest = null;
    this.second = { at: -Infinity, spread: null };
    this.partial = true;
    this.quoted = false;
    this.wideSec = 0;
    this.silentSec = 0;
  }

  /** Called once a second (`now`: our clock, ms); null until the spread and enough of its history are known. */
  read(symbol: string, now: number, tickSize: number | null): SpreadReading | null {
    if (symbol !== this.symbol || this.last === null) return null;
    // the rules also run at once on a candle close: that is not another second
    const closes = now - this.second.at >= CFG.evalThrottleMs / 2;
    const { quoted } = this;
    if (closes) {
      const spread = this.partial ? null : (this.narrowest ?? this.last);
      if (spread) this.history.add(symbol, now, spread.bps);
      this.second = { at: now, spread };
      this.partial = false;
      this.narrowest = this.last;
      this.quoted = false;
    }
    const medianBps = this.history.count(symbol) < CFG.spread.minSamples ? null : this.history.median(symbol, now);
    const { spread } = this.second;
    if (spread === null || medianBps === null) return null;
    // both prices are whole ticks: rounding only takes the float noise away
    const reading = { bps: spread.bps, medianBps, ticks: tickSize ? Math.round(spread.width / tickSize) : null };
    if (closes) {
      const wide = isWideSpread(reading, false);
      if (wide && !quoted) this.silentSec += 1;
      const hung = this.silentSec > CFG.spread.maxSilentSec;
      if (!wide || hung) this.wideSec = 0;
      if (wide && quoted) this.wideSec += 1 + (hung ? 0 : this.silentSec);
      if (!wide || quoted) this.silentSec = 0;
    }
    return { ...reading, wideSec: this.wideSec };
  }

  /** The median of the last hour, or the spread of this moment while there is no history; null when neither is known. */
  typical(symbol: string, now: number): number | null {
    return this.history.median(symbol, now) ?? (symbol === this.symbol ? (this.last?.bps ?? null) : null);
  }

  /** Forgets what has left the hour, of every symbol. */
  prune(now: number): void {
    this.history.pruneAll(now);
  }
}
