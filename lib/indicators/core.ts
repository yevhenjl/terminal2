// Pure indicator functions shared by the chart, the screener and the backtest (PRD §5, §10.3).
// Every function takes plain arrays, returns a series of the same length with `null` where the
// indicator is not defined yet, and never reads the clock or the config.

import { projectVolume } from "./volume";

/** Clamps to [0; 1] (the `c(·)` of PRD §10.3). */
export const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** Simple moving average of the last `n` values; defined from index `n − 1`. */
export function sma(values: readonly number[], n: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/**
 * Exponential moving average with α = 2 / (n + 1), started from the SMA of the first `n` values
 * (PRD §5: «EMA стартует с SMA первых N значений»); defined from index `n − 1`.
 */
export function ema(values: readonly number[], n: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < n) return out;
  const alpha = 2 / (n + 1);
  let prev = 0;
  for (let i = 0; i < n; i++) prev += values[i];
  prev /= n;
  out[n - 1] = prev;
  for (let i = n; i < values.length; i++) {
    prev = alpha * values[i] + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

export interface Hlc { h: number; l: number; c: number }

/** True range: max(h − l, |h − c₋₁|, |l − c₋₁|); the first candle has no previous close, so it is h − l. */
export function trueRanges(candles: readonly Hlc[]): number[] {
  return candles.map((k, i) => {
    if (i === 0) return k.h - k.l;
    const prevClose = candles[i - 1].c;
    return Math.max(k.h - k.l, Math.abs(k.h - prevClose), Math.abs(k.l - prevClose));
  });
}

/**
 * ATR with Wilder's smoothing (RMA): the first value is the SMA of the first `n` true ranges, then
 * ATRᵢ = ((n − 1) · ATRᵢ₋₁ + TRᵢ) / n (PRD §5, §10.3). Defined from index `n − 1`.
 */
export function atrWilder(candles: readonly Hlc[], n: number): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length < n) return out;
  // the true ranges in the same pass: the backtest comes here millions of times
  let prev = 0;
  for (let i = 0; i < candles.length; i++) {
    const { h, l } = candles[i];
    let tr = h - l;
    if (i > 0) {
      const before = candles[i - 1].c;
      tr = Math.max(tr, Math.abs(h - before), Math.abs(l - before));
    }
    if (i < n) {
      prev += tr;
      if (i === n - 1) out[i] = prev /= n;
    } else out[i] = prev = ((n - 1) * prev + tr) / n;
  }
  return out;
}

/** Population standard deviation of the last `n` values (Bollinger's σ); defined from index `n − 1`. */
export function stdev(values: readonly number[], n: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = n - 1; i < values.length; i++) {
    let mean = 0;
    for (let j = i - n + 1; j <= i; j++) mean += values[j];
    mean /= n;
    let sq = 0;
    for (let j = i - n + 1; j <= i; j++) sq += (values[j] - mean) ** 2;
    out[i] = Math.sqrt(sq / n);
  }
  return out;
}

/** Bollinger band width BBW = 4σₙ(close) / SMAₙ(close) (PRD §10.3); defined from index `n − 1`. */
export function bbw(closes: readonly number[], n: number): (number | null)[] {
  const mean = sma(closes, n);
  const sd = stdev(closes, n);
  return closes.map((_, i) => {
    const m = mean[i];
    const s = sd[i];
    return m === null || s === null || m === 0 ? null : (4 * s) / m;
  });
}

/**
 * PercentRankₙ as a fraction 0…1: the share of the other `n − 1` values of the window of `n` values ending
 * at `i` that are strictly below value `i`. 1 = the highest of the window, 0 = the lowest. Defined once the
 * window holds `n` defined values, so PercentRank₁₀₀ of BBW₂₀ starts at candle 119 (PRD §10.3).
 */
export function percentRank(values: readonly (number | null)[], n: number): (number | null)[] {
  return values.map((x, i) => {
    if (x === null || i < n - 1) return null;
    let below = 0;
    for (let j = i - n + 1; j < i; j++) {
      const v = values[j];
      if (v === null) return null;
      if (v < x) below++;
    }
    return below / (n - 1);
  });
}

/** Squeeze = 1 − PercentRankₘ(BBWₙ) (PRD §10.3): 1 when the bands are the narrowest of the last `m` candles. */
export function squeeze(closes: readonly number[], bbwPeriod: number, rankPeriod: number): (number | null)[] {
  return percentRank(bbw(closes, bbwPeriod), rankPeriod).map((r) => (r === null ? null : 1 - r));
}

/**
 * RVOL = V̂_close / SMAₙ(V) (PRD §8, §10.3). `previous` are the volumes of the closed candles before this one
 * (the last `n` are averaged, the candle itself is not part of its own average); for the forming candle the
 * volume is projected to the close (`elapsedMs` since its open), a closed candle passes `elapsedMs ≥ tfMs`.
 * Null without `n` previous candles or when their average is 0.
 */
export function rvol(volume: number, elapsedMs: number, tfMs: number, previous: readonly number[], n: number): number | null {
  if (previous.length < n) return null;
  let sum = 0;
  for (let i = previous.length - n; i < previous.length; i++) sum += previous[i];
  const avg = sum / n;
  if (!(avg > 0)) return null;
  return projectVolume(volume, elapsedMs, tfMs) / avg;
}
