import { describe, expect, test } from "vitest";
import klines from "@/fixtures/binance/klines-BTCUSDT-5m-120.json";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import type { Candle } from "@/lib/types";
import { candleDelta, cvd, cvdDivergence } from "./delta";

// fixtures/binance/klines-BTCUSDT-5m-120.json is a REST response exactly as Binance sent it
const candles = parseKlineRows(klines.rows, klines.fetchedAt);

describe("delta (PRD §8)", () => {
  test("matches the hand calculation 2·takerBuyQuote (field 10) − quoteVolume (field 7) on the fixture", () => {
    // 2·41 640 981.91330 − 68 615 649.81390, and so on, worked out by hand
    expect(candleDelta(candles[0])).toBeCloseTo(14_666_314.0127, 4);
    expect(candleDelta(candles[1])).toBeCloseTo(-2_636_859.7118, 4);
    expect(candleDelta(candles[2])).toBeCloseTo(-2_519_436.8872, 4);
  });

  test("all buys give +volume, all sells −volume", () => {
    expect(candleDelta({ qv: 1000, takerBuyQv: 1000 })).toBe(1000);
    expect(candleDelta({ qv: 1000, takerBuyQv: 0 })).toBe(-1000);
  });
});

describe("CVD (PRD §8)", () => {
  test("from the first visible candle: the hand-calculated running sum, nothing before i₀", () => {
    const fromZero = cvd(candles, { from: 0 });
    expect(fromZero[0]).toBeCloseTo(14_666_314.0127, 4);
    expect(fromZero[1]).toBeCloseTo(12_029_454.3009, 4);
    expect(fromZero[2]).toBeCloseTo(9_510_017.4137, 4);

    const fromOne = cvd(candles, { from: 1 });
    expect(fromOne[0]).toBeNull();
    expect(fromOne[1]).toBeCloseTo(-2_636_859.7118, 4);
    expect(fromOne[2]).toBeCloseTo(-5_156_296.599, 4);
  });

  test("equals the brute-force sum of deltas at every candle of the fixture", () => {
    const from = 17;
    const line = cvd(candles, { from });
    candles.forEach((_, t) => {
      if (t < from) return expect(line[t]).toBeNull();
      const brute = candles.slice(from, t + 1).reduce((s, c) => s + 2 * c.takerBuyQv - c.qv, 0);
      expect(line[t]).toBeCloseTo(brute, 4);
    });
  });

  test("from 00:00 UTC: the sum starts again with the first candle of every UTC day", () => {
    // in the fixture candle 22 opens at 00:00 UTC
    expect(new Date(candles[22].t).toISOString()).toMatch(/T00:00:00/);
    const line = cvd(candles, "utcDay");
    expect(line.every((v) => v !== null)).toBe(true);
    const sum = (a: number, b: number) => candles.slice(a, b + 1).reduce((s, c) => s + candleDelta(c), 0);
    expect(line[21]).toBeCloseTo(sum(0, 21), 4);
    expect(line[22]).toBeCloseTo(candleDelta(candles[22]), 4);
    expect(line[119]).toBeCloseTo(sum(22, 119), 4);
  });

  test("an anchor beyond the series or an empty series draws nothing", () => {
    const one: Candle[] = [{ t: 0, o: 1, h: 1, l: 1, c: 1, v: 1, qv: 10, takerBuyQv: 4, trades: 1, closed: true }];
    expect(cvd(one, { from: 5 })).toEqual([null]);
    expect(cvd([], "utcDay")).toEqual([]);
  });
});

describe("price / CVD divergence (H15)", () => {
  /** Candles by High, Low and Δ. */
  const of = (...rows: [number, number, number][]): Candle[] =>
    rows.map(([h, l, delta], t) => ({ t, o: l, h, l, c: h, v: 1, qv: 100, takerBuyQv: 50 + delta / 2, trades: 1, closed: true }));

  test("a new High is a divergence only when the CVD has no new high; the same for a Low", () => {
    expect(cvdDivergence(of([10, 5, 20], [11, 6, -10], [12, 7, 5]))).toBe("high"); // CVD 20, 10, 15
    expect(cvdDivergence(of([10, 5, 20], [11, 6, -10], [12, 7, 11]))).toBeNull(); // 20, 10, 21
    expect(cvdDivergence(of([10, 5, -20], [9, 4, 10], [8, 3, -5]))).toBe("low");
    expect(cvdDivergence(of([10, 5, -20], [9, 4, 10], [8, 3, -11]))).toBeNull();
    expect(cvdDivergence(of([10, 5, 20], [12, 6, -10], [12, 7, 5]))).toBeNull(); // the same High is no new one
  });

  test("a candle that takes both ends of the window says nothing", () => {
    expect(cvdDivergence(of([10, 5, 20], [11, 6, -20], [12, 4, 10]))).toBeNull();
    expect(cvdDivergence([])).toBeNull();
  });
});
