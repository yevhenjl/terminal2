import { describe, expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { baseAsset, changePct, hourAgoOpen, hourRefAt } from "./context-strip";

const c = (t: number, o: number): Candle => ({ t, o, h: o, l: o, c: o, v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed: true });

describe("context strip (PRD §4)", () => {
  test("the 1h reference is the open of the 1m candle 60 minutes before the newest", () => {
    const candles = Array.from({ length: 61 }, (_, i) => c(i * 60_000, 100 + i));
    expect(hourAgoOpen(candles)).toBe(100);
    expect(hourAgoOpen(candles.slice(1))).toBeNull();
    expect(hourAgoOpen([])).toBeNull();
  });

  test("change in %, null without a price or a reference", () => {
    expect(changePct(101, 100)).toBeCloseTo(1);
    expect(changePct(null, 100)).toBeNull();
    expect(changePct(100, null)).toBeNull();
    expect(baseAsset("ETHUSDT")).toBe("ETH");
  });
});

describe("1h reference at the clock", () => {
  test("follows the minute of now − 1 h; falls back to 60 minutes before the newest candle", () => {
    const candles = Array.from({ length: 61 }, (_, i) => ({ t: i * 60_000, o: 100 + i, h: 0, l: 0, c: 0, v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed: true }));
    expect(hourRefAt(candles, 3_600_000 + 30_000)).toBe(100);
    expect(hourRefAt(candles, 3_600_000 + 90_000)).toBe(101);
    expect(hourRefAt(candles, 99 * 3_600_000)).toBe(100);
  });
});
