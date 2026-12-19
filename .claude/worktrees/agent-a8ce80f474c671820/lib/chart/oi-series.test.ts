import { describe, expect, test } from "vitest";
import type { OIPoint } from "@/lib/types";
import { buildOiSeries, formatCompact, oiDeltas } from "./oi-series";

const M = 60_000;
const pt = (minutes: number, oiUsdt: number, oi = oiUsdt / 100): OIPoint => ({ t: minutes * M, oi, oiUsdt });

describe("OI line data", () => {
  test("USDT by default, coins on request, at the candle times in seconds", () => {
    const points = [pt(0, 1000), pt(5, 1100)];
    expect(buildOiSeries(points, "usdt", 5 * M)).toEqual([{ time: 0, value: 1000 }, { time: 300, value: 1100 }]);
    expect(buildOiSeries(points, "coins", 5 * M)).toEqual([{ time: 0, value: 10 }, { time: 300, value: 11 }]);
  });

  test("a missing period becomes a whitespace point, so the line breaks instead of being interpolated", () => {
    const points = [pt(0, 1000), pt(5, 1100), pt(20, 1300)]; // 10 and 15 are missing
    expect(buildOiSeries(points, "usdt", 5 * M)).toEqual([
      { time: 0, value: 1000 }, { time: 300, value: 1100 }, { time: 600 }, { time: 1200, value: 1300 },
    ]);
  });

  test("points closer than the period (the live ones) do not create gaps", () => {
    const points = [pt(0, 1000), pt(1, 1010), pt(2, 1020)];
    expect(buildOiSeries(points, "usdt", 5 * M).every((p) => "value" in p)).toBe(true);
  });

  test("empty in, empty out", () => {
    expect(buildOiSeries([], "usdt", 5 * M)).toEqual([]);
  });
});

describe("legend change over 1, 3 and 12 candles", () => {
  const T = 5 * M;
  // OI grows 1% every candle for 15 candles
  const points = Array.from({ length: 15 }, (_, i) => pt(i * 5, 1000 * 1.01 ** i));

  test("percent change of the newest value against the value N candles earlier", () => {
    const d = oiDeltas(points, "usdt", T, T);
    expect(d[1]).toBeCloseTo(1, 9);
    expect(d[3]).toBeCloseTo((1.01 ** 3 - 1) * 100, 9);
    expect(d[12]).toBeCloseTo((1.01 ** 12 - 1) * 100, 9);
  });

  test("null where history does not reach back, or there is a gap at that candle", () => {
    expect(oiDeltas(points.slice(-3), "usdt", T, T)).toEqual({ 1: expect.any(Number), 3: null, 12: null });
    const gapped = points.filter((_, i) => i !== 11); // candle 14 − 3 = 11 missing
    const d = oiDeltas(gapped, "usdt", T, T);
    expect(d[3]).toBeNull();
    expect(d[1]).not.toBeNull();
  });

  test("on the 1m chart the 5m series is stepped: the value in force at that minute counts", () => {
    // 5m points at 0, 5, 10 min; live point at minute 11; Δ over 3 one-minute candles → value at minute 8 = point at 5
    const pts = [pt(0, 1000), pt(5, 1100), pt(10, 1200), pt(11, 1260)];
    expect(oiDeltas(pts, "usdt", M, 5 * M)[3]).toBeCloseTo((1260 / 1100 - 1) * 100, 9);
  });

  test("no points, no deltas; a zero base gives null, not Infinity", () => {
    expect(oiDeltas([], "usdt", T, T)).toEqual({ 1: null, 3: null, 12: null });
    expect(oiDeltas([pt(0, 0), pt(5, 10)], "usdt", T, T)[1]).toBeNull();
  });
});

describe("compact numbers for the OI axis and legend", () => {
  test.each([
    [5_096_511_756, "5.10B"], [113_140.31, "113.14K"], [12_345_678, "12.35M"], [950, "950"], [0.5, "0.5"],
  ])("%d → %s", (value, text) => expect(formatCompact(value)).toBe(text));
});

describe("the live edge", () => {
  test("Binance publishes the newest period late, so a hole of one missing period before the live point is not a gap", () => {
    // history ends at minute 5, the live point is on the forming candle at minute 15; minute 10 is not published yet
    const points = [pt(0, 1000), pt(5, 1100), pt(15, 1150)];
    expect(buildOiSeries(points, "usdt", 5 * M).every((p) => "value" in p)).toBe(true);
  });

  test("a bigger hole before the live point is still a gap", () => {
    const points = [pt(0, 1000), pt(5, 1100), pt(25, 1150)];
    expect(buildOiSeries(points, "usdt", 5 * M).map((p) => "value" in p)).toEqual([true, true, false, true]);
  });
});
