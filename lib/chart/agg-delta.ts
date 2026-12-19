import { DEFAULTS } from "@/config/defaults";
import { candleDelta } from "@/lib/indicators/delta";
import type { Candle } from "@/lib/types";

/** One aggregate trade of the shown symbol (`@aggTrade`, PRD §8). */
export interface AggTrade {
  /** First and last trade id of the aggregate (`f`, `l`): trade ids are consecutive per symbol, so a gap means missed trades. */
  firstId: number;
  lastId: number;
  /** Trade time `T`, exchange clock, ms. */
  time: number;
  price: number;
  /** Coins, RPI trades included (`q`, PRD §8). */
  qty: number;
  /** `m = true`: the buyer was the maker, so the aggressor sold. */
  sellerAggressor: boolean;
}

/** Result of comparing one closed candle's kline delta with the sum of its aggTrades. */
export interface DeltaCheck {
  /** Candle open time, ms. */
  t: number;
  /** Δ from the kline (`2·Q − q`), USDT. */
  kline: number;
  /** Δ from the aggTrades of the candle, USDT. */
  agg: number;
  /** |kline − agg| as a share of the candle's quote volume, %. */
  diffPct: number;
  ok: boolean;
}

/**
 * Largest difference between the kline delta and the aggTrade delta, in % of the candle's quote volume, that still
 * counts as a match. The kline sums the same trades, so only the rounding of `p·q` and RPI bookkeeping differ.
 */
export const DELTA_CHECK_TOLERANCE_PCT = DEFAULTS.chart.deltaCheckTolerancePct;
/** Candles of the past the tracker keeps sums for: the close of a candle arrives a little after the boundary. */
const KEEP_BUCKETS = 3;

interface Bucket { delta: number; qv: number; complete: boolean; }

/**
 * Cross-check of the delta (PRD §8: «поток `@aggTrade` СЛЕДУЕТ использовать для сверки»). Sums the signed quote
 * volume of every aggTrade per candle of the chart's timeframe and, once that candle has closed and a trade of a
 * later candle proves all of its trades are in, compares the sum with the candle's kline delta. Only a candle seen
 * whole counts: its first trade must directly follow one already seen (`f` = previous `l` + 1), and no trade id may be
 * skipped. Binance's own `@aggTrade` covers every trade; a thinned recording never passes this, so it cannot raise a
 * false mismatch.
 */
export class AggDeltaCheck {
  private readonly buckets = new Map<number, Bucket>();
  private lastId: number | null = null;
  /** Candle of the last trade seen: after a gap, every candle from it on may have lost trades. */
  private lastOpen = -Infinity;
  private newestBucket = -Infinity;
  private readonly closed = new Map<number, Candle>();
  private last: DeltaCheck | null = null;

  constructor(private readonly tfMs: number) {}

  addTrade(trade: AggTrade): void {
    if (this.lastId !== null && trade.lastId <= this.lastId) return; // a repeat after a resubscribe
    const open = Math.floor(trade.time / this.tfMs) * this.tfMs;
    const consecutive = this.lastId !== null && trade.firstId === this.lastId + 1;
    let bucket = this.buckets.get(open);
    if (!bucket) {
      bucket = { delta: 0, qv: 0, complete: consecutive };
      this.buckets.set(open, bucket);
    } else if (!consecutive) {
      bucket.complete = false;
    }
    if (!consecutive) {
      // The missed trades may belong to any candle from the one of the last trade seen up to this one
      for (const [t, b] of this.buckets) if (t >= this.lastOpen) b.complete = false;
    }
    const quote = trade.price * trade.qty;
    bucket.qv += quote;
    bucket.delta += trade.sellerAggressor ? -quote : quote;
    this.lastId = trade.lastId;
    this.lastOpen = open;
    if (open > this.newestBucket) {
      this.newestBucket = open;
      for (const t of this.buckets.keys()) if (t < open - KEEP_BUCKETS * this.tfMs) this.buckets.delete(t);
    }
    this.settle();
  }

  /** Feeds the chart's candles; closed ones are compared as soon as their trades are known to be complete. */
  addCandles(candles: readonly Candle[]): void {
    for (const c of candles) if (c.closed && this.buckets.has(c.t)) this.closed.set(c.t, c);
    this.settle();
  }

  /** The newest comparison, or null before any candle could be checked. */
  lastCheck(): DeltaCheck | null {
    return this.last;
  }

  /** Δ of the forming candle from aggTrades, when it has been seen from its first trade on (for the per-second delta of ticket 33). */
  formingDelta(openTime: number): number | null {
    const bucket = this.buckets.get(openTime);
    return bucket?.complete ? bucket.delta : null;
  }

  private settle(): void {
    for (const [t, candle] of this.closed) {
      const bucket = this.buckets.get(t);
      if (!bucket) { this.closed.delete(t); continue; }
      if (this.newestBucket <= t) continue; // trades of this candle may still be on the way
      this.closed.delete(t);
      this.buckets.delete(t);
      if (!bucket.complete) continue;
      const kline = candleDelta(candle);
      const diffPct = candle.qv > 0 ? (Math.abs(kline - bucket.delta) / candle.qv) * 100 : 0;
      this.last = { t, kline, agg: bucket.delta, diffPct, ok: diffPct <= DELTA_CHECK_TOLERANCE_PCT };
    }
  }
}
