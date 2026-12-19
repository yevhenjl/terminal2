import { expect, test } from "vitest";
import { atrWilder, bbw, clamp01, ema, percentRank, rvol, sma, squeeze, stdev, trueRanges } from "./core";

// Reference values worked out by hand (PRD §5, §10.3); the fixture test checks the same functions on real candles.

test("SMA is the mean of the last n values, defined from n − 1", () => {
  expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  expect(sma([1, 2], 3)).toEqual([null, null]);
});

test("EMA starts from the SMA of the first n values, then α = 2 / (n + 1)", () => {
  // n = 3 → α = 0.5: seed (1+2+3)/3 = 2, then 0.5·4 + 0.5·2 = 3, then 0.5·5 + 0.5·3 = 4
  expect(ema([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  expect(ema([1, 2], 3)).toEqual([null, null]);
});

const candles = [
  { h: 10, l: 8, c: 9 },
  { h: 11, l: 9, c: 10 },
  { h: 13, l: 10, c: 12 },
  { h: 12, l: 7, c: 8 },
  { h: 9, l: 8.5, c: 9 },
];

test("true range takes the gap to the previous close; the first candle is h − l", () => {
  expect(trueRanges(candles)).toEqual([2, 2, 3, 5, 1]);
});

test("ATR (Wilder): first value = SMA of the first n TR, then (n−1)·ATR₋₁ + TR over n", () => {
  const atr = atrWilder(candles, 3);
  expect(atr.slice(0, 2)).toEqual([null, null]);
  expect(atr[2]).toBeCloseTo(7 / 3, 12);
  expect(atr[3]).toBeCloseTo(29 / 9, 12); // (2·7/3 + 5) / 3
  expect(atr[4]).toBeCloseTo(67 / 27, 12); // (2·29/9 + 1) / 3
});

test("σ is the population deviation; BBW = 4σ / SMA", () => {
  const xs = [2, 4, 4, 4, 5, 5, 7, 9]; // mean 5, σ 2
  expect(stdev(xs, 8).at(-1)).toBeCloseTo(2, 12);
  expect(bbw(xs, 8).at(-1)).toBeCloseTo(1.6, 12);
  expect(bbw(xs, 8).slice(0, 7)).toEqual(new Array(7).fill(null));
});

test("PercentRank: share of the other values of the window below the current one", () => {
  expect(percentRank([3, 1, 2, 4, 0], 4)).toEqual([null, null, null, 1, 0]);
  expect(percentRank([3, 1, 2, 2], 4)).toEqual([null, null, null, 1 / 3]); // ties are not «below»
  expect(percentRank([null, 1, 2, 3, 4], 4)).toEqual([null, null, null, null, 1]);
});

test("Squeeze = 1 − PercentRank₁₀₀(BBW₂₀) needs 119 candles, and is 1 when the bands are the narrowest", () => {
  // widening swings, then a quiet stretch: the last BBW is the lowest of its 100
  const closes = Array.from({ length: 140 }, (_, i) => 100 + (i < 120 ? Math.sin(i) * (1 + i / 20) : Math.sin(i) * 0.01));
  const sq = squeeze(closes, 20, 100);
  expect(sq[117]).toBeNull();
  expect(sq[118]).not.toBeNull();
  expect(sq.at(-1)).toBe(1);
});

test("RVOL projects the forming candle from 25% of it on and divides by the SMA of the 20 candles before", () => {
  const prev = new Array(20).fill(100);
  const T = 900_000;
  expect(rvol(300, T / 2, T, prev, 20)).toBeCloseTo(6, 12); // 300 · 2 / 100
  expect(rvol(300, T / 10, T, prev, 20)).toBeCloseTo(12, 12); // floor at 25%: 300 · 4 / 100
  expect(rvol(300, T, T, prev, 20)).toBeCloseTo(3, 12); // closed: no projection
  expect(rvol(300, T, T, [...new Array(30).fill(1), ...prev], 20)).toBeCloseTo(3, 12); // only the last 20 count
  expect(rvol(300, T, T, prev.slice(1), 20)).toBeNull();
  expect(rvol(300, T, T, new Array(20).fill(0), 20)).toBeNull();
});

test("clamp keeps [0; 1] and maps NaN to 0", () => {
  expect([clamp01(-1), clamp01(0.4), clamp01(3), clamp01(NaN)]).toEqual([0, 0.4, 1, 0]);
});
