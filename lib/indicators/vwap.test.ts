import { describe, expect, test } from "vitest";
import klines from "@/fixtures/binance/klines-BTCUSDT-5m-120.json";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import type { Candle } from "@/lib/types";
import { utcDayStart, vwapFrom, vwapNow, vwapOnBars } from "./vwap";

// fixtures/binance/klines-BTCUSDT-5m-120.json is a REST response exactly as Binance sent it; BTCUSDT tick = 0.10
const candles = parseKlineRows(klines.rows, klines.fetchedAt);
const TICK = 0.1;
const BANDS = [1, 2, 2.5] as const;

/** The PRD formula written out literally, no running sums: tp, Σ tp·v / Σ v, √(Σ v·(tp − VWAP)² / Σ v). */
function bruteForce(slice: readonly Candle[]) {
  const tp = slice.map((k) => (k.h + k.l + k.c) / 3);
  const w = slice.reduce((s, k) => s + k.v, 0);
  const vwap = slice.reduce((s, k, i) => s + tp[i] * k.v, 0) / w;
  const sigma = Math.sqrt(slice.reduce((s, k, i) => s + k.v * (tp[i] - vwap) ** 2, 0) / w);
  return { vwap, sigma };
}

describe("VWAP (PRD §5)", () => {
  test("matches the hand calculation to 1 tick on the fixture", () => {
    // worked out by hand from the first three rows (h, l, c, v):
    // tp₀ = (44105.6 + 43970.4 + 44081.9) / 3 = 44052.6333, v₀ = 1558.837
    // tp₁ = (44108 + 43996 + 44002) / 3 = 44035.3333, v₁ = 615.669 → VWAP₁ = 44047.7352, σ₁ = 7.7940
    // tp₂ = (44018 + 43975 + 44015) / 3 = 44002.6667, v₂ = 385.218 → VWAP₂ = 44040.9527, σ₂ = 17.6431
    const points = vwapFrom(candles, candles[0].t, BANDS);
    const hand = [
      { vwap: 44052.6333, sigma: 0 },
      { vwap: 44047.7352, sigma: 7.794 },
      { vwap: 44040.9527, sigma: 17.6431 },
    ];
    hand.forEach(({ vwap, sigma }, i) => {
      expect(Math.abs(points[i].vwap - vwap)).toBeLessThan(TICK);
      expect(Math.abs(points[i].upper1 - (vwap + sigma))).toBeLessThan(TICK);
      expect(Math.abs(points[i].lower2 - (vwap - 2 * sigma))).toBeLessThan(TICK);
      expect(Math.abs(points[i].upper25 - (vwap + 2.5 * sigma))).toBeLessThan(TICK);
    });
    expect(points[2].vwap).toBeCloseTo(44040.952725, 5);
  });

  test("equals the literal formula at every candle of the fixture, from any anchor", () => {
    for (const from of [0, 37, 100]) {
      const points = vwapFrom(candles, candles[from].t, BANDS);
      expect(points).toHaveLength(candles.length - from);
      points.forEach((p, j) => {
        const { vwap, sigma } = bruteForce(candles.slice(from, from + j + 1));
        expect(p.t).toBe(candles[from + j].t);
        expect(Math.abs(p.vwap - vwap)).toBeLessThan(1e-6);
        expect(Math.abs(p.upper1 - p.vwap - sigma)).toBeLessThan(1e-6);
        expect(Math.abs(p.vwap - p.lower1 - sigma)).toBeLessThan(1e-6);
        expect(Math.abs(p.upper2 - p.vwap - 2 * sigma)).toBeLessThan(1e-6);
        expect(Math.abs(p.vwap - p.lower25 - 2.5 * sigma)).toBeLessThan(1e-6);
      });
    }
  });

  test("skips candles before the anchor and leaves no point while the volume is still zero", () => {
    const k = (t: number, p: number, v: number) => ({ t, h: p, l: p, c: p, v });
    const points = vwapFrom([k(0, 1, 5), k(60, 2, 0), k(120, 3, 0), k(180, 6, 1), k(240, 4, 1)], 60, BANDS);
    expect(points.map((p) => p.t)).toEqual([180, 240]);
    expect(points[0].vwap).toBe(6);
    expect(points[1].vwap).toBe(5);
    expect(points[1].upper1).toBe(6);
  });

  test("session starts at 00:00 UTC", () => {
    expect(utcDayStart(Date.UTC(2026, 11, 19, 23, 59, 59))).toBe(Date.UTC(2026, 11, 19));
    expect(utcDayStart(Date.UTC(2026, 11, 20))).toBe(Date.UTC(2026, 11, 20));
  });

});

describe("VWAP on chart bars", () => {
  // 1m candles over two hours with a varying price and volume
  const base = Date.UTC(2026, 11, 19, 10);
  const oneMinute = Array.from({ length: 120 }, (_, i) => {
    const p = 100 + Math.sin(i / 5) * 3 + i * 0.05;
    return { t: base + i * 60_000, h: p + 0.4, l: p - 0.3, c: p + 0.1, v: 1 + (i % 7) };
  });
  const points = vwapFrom(oneMinute, base + 7 * 60_000, BANDS);
  const bars = (tfMs: number) => Array.from({ length: 7200_000 / tfMs }, (_, i) => base + i * tfMs);

  test("each bar shows the value at its close; bars that end before the anchor have none", () => {
    const five = vwapOnBars(points, bars(300_000), 300_000);
    expect(five[0].t).toBe(base + 300_000); // the bar 10:05 holds the anchor 10:07
    expect(five[0].point.t).toBe(base + 9 * 60_000);
    expect(five.at(-1)!.point).toBe(points.at(-1));
  });

  test("changing the timeframe does not change the line value", () => {
    const at = (tfMs: number) => new Map(vwapOnBars(points, bars(tfMs), tfMs).map(({ t, point }) => [t + tfMs, point.vwap]));
    const m1 = at(60_000);
    const m5 = at(300_000);
    const m15 = at(900_000);
    const h1 = at(3_600_000);
    for (const [end, v] of m15) {
      expect(m5.get(end)).toBe(v);
      expect(m1.get(end)).toBe(v);
    }
    for (const [end, v] of h1) expect(m1.get(end)).toBe(v);
    // the forming bar: the latest value on every timeframe
    expect([...h1.values()].at(-1)).toBe(points.at(-1)!.vwap);
    expect([...m5.values()].at(-1)).toBe(points.at(-1)!.vwap);
  });

  test("a bar without 1m candles of its own carries the last value", () => {
    const gapped = points.filter((p) => p.t < base + 20 * 60_000 || p.t >= base + 30 * 60_000);
    const five = vwapOnBars(gapped, bars(300_000), 300_000);
    const bar20 = five.find((b) => b.t === base + 20 * 60_000)!;
    expect(bar20.point.t).toBe(base + 19 * 60_000);
  });
});

test("the VWAP of now is the last point of the line", () => {
  for (const n of [1, 2, 40, candles.length]) {
    const part = candles.slice(0, n);
    const now = vwapNow(part, candles[0].t)!;
    const last = vwapFrom(part, candles[0].t, BANDS).at(-1)!;
    expect([now.vwap, now.vwap + now.sigma]).toEqual([last.vwap, last.upper1]);
  }
  expect(vwapNow(candles, candles.at(-1)!.t + 1)).toBeNull();
  expect(vwapNow(candles.map((k) => ({ ...k, v: 0 })), candles[0].t)).toBeNull();
});
