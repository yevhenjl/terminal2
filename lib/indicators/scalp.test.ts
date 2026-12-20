import { describe, expect, test } from "vitest";
import {
  beta, choppiness, costRatio, cvdSum, efficiencyRatio, hourOfDayProfile, natr, relativeStrength, returnPct, rvolHour,
  rvolTimeOfDay, trapezoid,
} from "./scalp";

// Every expected value below is worked out by hand in the comment next to it (PRD §10.6 acceptance)
describe("Scalp Rating indicators", () => {
  test("ER: net move over the path", () => {
    // |12 − 10| / (|11−10| + |10−11| + |12−10|) = 2 / 4
    expect(efficiencyRatio([10, 11, 10, 12], 3)).toBe(0.5);
    expect(efficiencyRatio([10, 11, 12, 13], 3)).toBe(1);
    expect(efficiencyRatio([10, 10, 10, 10], 3)).toBe(0); // no movement at all
    expect(efficiencyRatio([10, 11, 12], 3)).toBeNull(); // needs n + 1 closes
    // only the newest n + 1 closes count
    expect(efficiencyRatio([50, 10, 11, 10, 12], 3)).toBe(0.5);
  });

  test("NATR: Wilder ATR over the last close, in percent", () => {
    // TR = 2, max(2, |12−10|, |10−10|) = 2, max(1, |12−11|, |11−11|) = 1; ATR₂ = (2+2)/2 = 2, then (1·2 + 1)/2 = 1.5
    // NATR = 1.5 / 11.5 × 100 = 13.0435 %
    const candles = [{ h: 11, l: 9, c: 10 }, { h: 12, l: 10, c: 11 }, { h: 12, l: 11, c: 11.5 }];
    expect(natr(candles, 2)).toBeCloseTo(13.0435, 3);
    expect(natr(candles.slice(0, 1), 2)).toBeNull();
  });

  test("CHOP: log₁₀(ΣTR / range) / log₁₀ n × 100", () => {
    // window of n = 2 after the first candle: TR = max(2, |11−9.5|, |9−9.5|) = 2 and max(2, |12−10|, |10−10|) = 2
    // range = max(11, 12) − min(9, 10) = 3; CHOP = 100 · log₁₀(4/3) / log₁₀ 2 = 41.504
    const candles = [{ h: 10, l: 9, c: 9.5 }, { h: 11, l: 9, c: 10 }, { h: 12, l: 10, c: 11 }];
    expect(choppiness(candles, 2)).toBeCloseTo(41.504, 3);
    // a saw inside a narrow range: TR 2 + 2 over a range of 2 → 100 · log₁₀ 2 / log₁₀ 2 = 100
    expect(choppiness([{ h: 11, l: 9, c: 9 }, { h: 11, l: 9, c: 11 }, { h: 11, l: 9, c: 9 }], 2)).toBeCloseTo(100, 6);
    expect(choppiness([{ h: 1, l: 1, c: 1 }, { h: 1, l: 1, c: 1 }, { h: 1, l: 1, c: 1 }], 2)).toBeNull();
    expect(choppiness(candles.slice(0, 2), 2)).toBeNull();
  });

  test("β: cov / var of candle returns against the benchmark", () => {
    // benchmark returns +1 %, −1 %; own returns +2 %, −2 % → β = 2
    expect(beta([100, 102, 99.96], [100, 101, 99.99], 2)).toBeCloseTo(2, 9);
    // opposite moves → β = −1
    expect(beta([100, 99, 99.99], [100, 101, 99.99], 2)).toBeCloseTo(-1, 9);
    expect(beta([100, 101, 102], [100, 100, 100], 2)).toBeNull(); // the benchmark did not move
    expect(beta([100, 101], [100, 101, 102], 2)).toBeNull(); // not aligned
  });

  test("return and RS: own part of the hour's move", () => {
    expect(returnPct([100, 50, 103], 2)).toBeCloseTo(3, 9);
    expect(returnPct([100, 103], 2)).toBeNull();
    // r = 3 %, β = 2, BTC +1 % → RS = 3 − 2 · 1 = 1
    expect(relativeStrength(3, 2, 1)).toBe(1);
  });

  test("RVOL by time of day and the 24 h fallback", () => {
    const h5 = Date.UTC(2026, 11, 18, 5);
    const day = 86_400_000;
    const profile = hourOfDayProfile([
      { t: h5 - 14 * day, qv: 9999, closed: true }, // before the window
      { t: h5 - day, qv: 100, closed: true },
      { t: h5, qv: 300, closed: true },
      { t: h5 + 3_600_000, qv: 50, closed: false }, // forming
    ], h5 - 13 * day);
    expect(profile[5]).toBe(200); // (100 + 300) / 2
    expect(profile[6]).toBeNull();
    expect(profile).toHaveLength(24);
    // 12 candles of 5m worth 500 against a mean hour of 200 → 2.5×
    expect(rvolTimeOfDay(500, 200)).toBe(2.5);
    expect(rvolTimeOfDay(500, null)).toBeNull();
    // 500 against 24 000 / 24 = 1000 → 0.5×
    expect(rvolHour(500, 24_000)).toBe(0.5);
  });

  test("cost ratio: spread and both taker fees over NATR₅", () => {
    // (2 / 100 + 2 · 0.05) / 0.6 = 0.12 / 0.6 = 0.2
    expect(costRatio(2, 0.05, 0.6)).toBeCloseTo(0.2, 12);
    expect(costRatio(2, 0.05, 0)).toBeNull();
  });

  test("trapezoid over NATR₅: 0 at 0.15 %, 1 on 0.35–1.0 %, 0 at 3 %", () => {
    const t = (x: number) => trapezoid(x, 0.15, 0.35, 1, 3);
    expect(t(0.1)).toBe(0);
    expect(t(0.15)).toBe(0);
    expect(t(0.25)).toBeCloseTo(0.5, 12); // (0.25 − 0.15) / 0.2
    expect(t(0.35)).toBe(1);
    expect(t(1)).toBe(1);
    expect(t(2)).toBeCloseTo(0.5, 12); // (3 − 2) / 2
    expect(t(3)).toBe(0);
    expect(t(Number.NaN)).toBe(0);
  });

  test("CVD of candles: Σ (2 · taker buy − total)", () => {
    // (140 − 100) + (20 − 50) = 10
    expect(cvdSum([{ qv: 100, takerBuyQv: 70 }, { qv: 50, takerBuyQv: 10 }])).toBe(10);
  });
});
