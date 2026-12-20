// Pure indicators of the Scalp Rating (PRD §10.6). Each takes plain arrays (oldest first), looks at the newest
// values only and returns one number, or null when the input is too short or the value is undefined.
// Nothing here reads the clock or the config.

import { atrWilder, trueRanges, type Hlc } from "./core";

/** NATRₙ in percent: ATRₙ (Wilder) of the last candle over its close × 100. */
export function natr(candles: readonly Hlc[], n: number): number | null {
  if (candles.length < n) return null;
  const atr = atrWilder(candles, n).at(-1);
  const close = candles.at(-1)!.c;
  return atr === null || atr === undefined || !(close > 0) ? null : (atr / close) * 100;
}

/**
 * Kaufman's efficiency ratio ERₙ = |c_t − c_{t−n}| / Σ_{i=t−n+1..t} |c_i − c_{i−1}| (PRD §10.6): 1 = a straight move,
 * near 0 = a saw. Needs n + 1 closes; a flat window (no movement at all) is 0.
 */
export function efficiencyRatio(closes: readonly number[], n: number): number | null {
  if (closes.length < n + 1) return null;
  const t = closes.length - 1;
  let path = 0;
  for (let i = t - n + 1; i <= t; i++) path += Math.abs(closes[i] - closes[i - 1]);
  return path === 0 ? 0 : Math.abs(closes[t] - closes[t - n]) / path;
}

/**
 * Choppiness Index CHOPₙ = 100 · log₁₀(Σ TR / (max high − min low)) / log₁₀ n over the last n candles (PRD §10.6).
 * TR uses the previous close, so n + 1 candles are needed. Above 61.8 = a saw; null when the window has no range.
 */
export function choppiness(candles: readonly Hlc[], n: number): number | null {
  if (candles.length < n + 1) return null;
  const window = candles.slice(-n - 1);
  const tr = trueRanges(window).slice(1);
  let hi = -Infinity;
  let lo = Infinity;
  for (const k of window.slice(1)) {
    hi = Math.max(hi, k.h);
    lo = Math.min(lo, k.l);
  }
  const range = hi - lo;
  if (!(range > 0)) return null;
  const sum = tr.reduce((a, b) => a + b, 0);
  return (100 * Math.log10(sum / range)) / Math.log10(n);
}

/** Simple return over the last n candles in percent: (c_t / c_{t−n} − 1) × 100. */
export function returnPct(closes: readonly number[], n: number): number | null {
  if (closes.length < n + 1) return null;
  const from = closes[closes.length - 1 - n];
  return from > 0 ? (closes[closes.length - 1] / from - 1) * 100 : null;
}

/**
 * β = cov(r, r_bench) / var(r_bench) of simple candle returns over the last n candles (PRD §10.6: 288 candles of 5m,
 * 24 h). `closes` and `benchCloses` must be aligned by candle time (the caller joins them); n + 1 closes are needed.
 * Null when the benchmark did not move at all.
 */
export function beta(closes: readonly number[], benchCloses: readonly number[], n: number): number | null {
  if (closes.length !== benchCloses.length || closes.length < n + 1) return null;
  const a: number[] = [];
  const b: number[] = [];
  for (let i = closes.length - n; i < closes.length; i++) {
    if (!(closes[i - 1] > 0) || !(benchCloses[i - 1] > 0)) return null;
    a.push(closes[i] / closes[i - 1] - 1);
    b.push(benchCloses[i] / benchCloses[i - 1] - 1);
  }
  const meanA = a.reduce((x, y) => x + y, 0) / n;
  const meanB = b.reduce((x, y) => x + y, 0) / n;
  let cov = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    cov += (a[i] - meanA) * (b[i] - meanB);
    varB += (b[i] - meanB) ** 2;
  }
  return varB > 0 ? cov / varB : null;
}

/** RS₁ₕ = r₁ₕ − β · r₁ₕ(BTC), in percent (PRD §10.6): the part of the hour's move that is the coin's own. */
export function relativeStrength(r1hPct: number, betaValue: number, benchR1hPct: number): number {
  return r1hPct - betaValue * benchR1hPct;
}

/**
 * Mean turnover per UTC hour of day over 1h candles (index = hour 0…23), for RVOLᵗᵒᵈ (PRD §10.6). Only closed
 * candles that opened at or after `sinceMs` count; an hour without any candle is null.
 */
export function hourOfDayProfile(candles: readonly { t: number; qv: number; closed: boolean }[], sinceMs: number): (number | null)[] {
  const sum = new Array<number>(24).fill(0);
  const count = new Array<number>(24).fill(0);
  for (const k of candles) {
    if (!k.closed || k.t < sinceMs) continue;
    const h = new Date(k.t).getUTCHours();
    sum[h] += k.qv;
    count[h]++;
  }
  return sum.map((s, h) => (count[h] > 0 ? s / count[h] : null));
}

/** RVOLᵗᵒᵈ₁ₕ = Σ₁₂ V₅ₘ / mean₁₄d(V₁ₕ | hour = h) (PRD §10.6); null without a usable mean. */
export function rvolTimeOfDay(hourVolume: number, meanOfHour: number | null): number | null {
  return meanOfHour !== null && meanOfHour > 0 ? hourVolume / meanOfHour : null;
}

/** RVOL₁ₕ = Σ₁₂ V₅ₘ / (QV₂₄ / 24) (PRD §10.6): the fallback while the time-of-day profile is not loaded. */
export function rvolHour(hourVolume: number, quoteVol24h: number): number | null {
  return quoteVol24h > 0 ? hourVolume / (quoteVol24h / 24) : null;
}

/**
 * Cost ratio CR = (spread_bps / 100 + 2 · fee_taker%) / NATR₅% (PRD §10.6): the share of a typical 5m move that the
 * round trip eats. Null when NATR is 0.
 */
export function costRatio(spreadBps: number, feeTakerPct: number, natr5Pct: number): number | null {
  return natr5Pct > 0 ? (spreadBps / 100 + 2 * feeTakerPct) / natr5Pct : null;
}

/**
 * Trapezoid membership: 0 at or below `zeroBelow`, rising linearly to 1 at `fullFrom`, 1 up to `fullTo`, falling to 0
 * at `zeroAbove` and beyond (PRD §10.6 s_vol over NATR₅).
 */
export function trapezoid(x: number, zeroBelow: number, fullFrom: number, fullTo: number, zeroAbove: number): number {
  if (!Number.isFinite(x) || x <= zeroBelow || x >= zeroAbove) return 0;
  if (x < fullFrom) return (x - zeroBelow) / (fullFrom - zeroBelow);
  if (x <= fullTo) return 1;
  return (zeroAbove - x) / (zeroAbove - fullTo);
}

/** Net taker flow of candles in quote currency: Σ (taker buy − taker sell) = Σ (2 · takerBuyQv − qv). */
export function cvdSum(candles: readonly { qv: number; takerBuyQv: number }[]): number {
  let sum = 0;
  for (const k of candles) sum += 2 * k.takerBuyQv - k.qv;
  return sum;
}
