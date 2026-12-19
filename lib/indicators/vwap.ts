// VWAP (PRD §5 «VWAP»). Pure functions shared by the chart, the screener and the backtest: they take plain arrays,
// never read the clock or the config.

import type { Candle, VwapPoint } from "@/lib/types";

export type VwapCandle = Pick<Candle, "t" | "h" | "l" | "c" | "v">;

/** Band offsets in σ: ±k₁σ, ±k₂σ, ±k₃σ (PRD: 1, 2 and 2.5), as `upper1`, `upper2`, `upper25` of `VwapPoint`. */
export type VwapBands = readonly [number, number, number];

const DAY_MS = 86_400_000;

/** 00:00 UTC of the day `t` (ms) falls in: where the session VWAP starts. */
export function utcDayStart(t: number): number {
  return Math.floor(t / DAY_MS) * DAY_MS;
}

/**
 * VWAP and its σ bands from the candle that opens at or after `fromT`, one point per candle after it:
 * tpᵢ = (hᵢ + lᵢ + cᵢ) / 3, VWAPₜ = Σ tpᵢ·vᵢ / Σ vᵢ, σₜ = √(Σ vᵢ·(tpᵢ − VWAPₜ)² / Σ vᵢ), sums over i ≤ t (v in coins).
 * The weighted mean and the sum of squared deviations are updated incrementally (West's algorithm), which is the same
 * σ without the cancellation of Σ v·tp² − VWAP²·Σ v at prices of 10⁴–10⁵. Candles must be ascending by `t`. A point is
 * left out while the volume so far is still zero (the VWAP is not defined there).
 */
export function vwapFrom(candles: readonly VwapCandle[], fromT: number, bands: VwapBands): VwapPoint[] {
  const out: VwapPoint[] = [];
  let w = 0;
  let mean = 0;
  let m2 = 0;
  for (const k of candles) {
    if (k.t < fromT) continue;
    const v = k.v;
    if (v > 0) {
      const tp = (k.h + k.l + k.c) / 3;
      w += v;
      const delta = tp - mean;
      mean += (v / w) * delta;
      m2 += v * delta * (tp - mean);
    }
    if (w <= 0) continue;
    const sigma = Math.sqrt(Math.max(0, m2 / w));
    out.push({
      t: k.t, vwap: mean,
      upper1: mean + bands[0] * sigma, lower1: mean - bands[0] * sigma,
      upper2: mean + bands[1] * sigma, lower2: mean - bands[1] * sigma,
      upper25: mean + bands[2] * sigma, lower25: mean - bands[2] * sigma,
    });
  }
  return out;
}

/**
 * The VWAP as a line on chart bars of `tfMs` (PRD §5: the sums always use 1m candles, so the line does not depend on the
 * chart timeframe). Each bar opening at T gets the point of the last 1m candle that opens before T + tfMs, that is the
 * value at the bar's close (or now, for the forming bar); bars that end before the first point get none. `points` and
 * `barTimes` are ascending.
 */
export function vwapOnBars(points: readonly VwapPoint[], barTimes: readonly number[], tfMs: number): { t: number; point: VwapPoint }[] {
  const out: { t: number; point: VwapPoint }[] = [];
  let j = -1;
  for (const t of barTimes) {
    while (j + 1 < points.length && points[j + 1].t < t + tfMs) j++;
    // a bar with no 1m candle of its own (a gap in trading) carries the last value: it is the VWAP at that time
    if (j >= 0) out.push({ t, point: points[j] });
  }
  return out;
}
