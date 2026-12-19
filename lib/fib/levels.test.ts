import { describe, expect, it } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { Candle } from "@/lib/types";
import {
  adequateAnchor, autoAnchorIndex, autoscaleRange, buildFibGrid, candleRange, fibLevels, inZone, roundToTick,
} from "./levels";

const KS = DEFAULTS.fib.levels;
const STEP = 300_000;
const candle = (i: number, o: number, h: number, l: number, c: number, closed = true): Candle => ({
  t: i * STEP, o, h, l, c, v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed,
});
const byK = (levels: { k: number; price: number }[]) => Object.fromEntries(levels.map((l) => [l.k, l.price]));

describe("fibLevels", () => {
  // PRD §7 example: a green candle Low 100.00, High 102.00
  const up = { low: 100, high: 102, up: true };

  it("matches the PRD §7 example table in both orientations", () => {
    const ext = byK(fibLevels(up, "extension", KS, "0.01"));
    const ret = byK(fibLevels(up, "retracement", KS, "0.01"));
    expect([ext[0.5], ext[1], ext[1.272], ext[1.414], ext[1.618], ext[2]]).toEqual([101, 102, 102.54, 102.83, 103.24, 104]);
    expect([ret[0.5], ret[1], ret[1.272], ret[1.414], ret[1.618], ret[2]]).toEqual([101, 100, 99.46, 99.17, 98.76, 98]);
  });

  it("puts the extension of a red candle below its Low and the retracement above its High", () => {
    const down = { low: 100, high: 102, up: false };
    const ext = byK(fibLevels(down, "extension", KS, "0.01"));
    const ret = byK(fibLevels(down, "retracement", KS, "0.01"));
    expect([ext[0], ext[1], ext[1.414], ext[1.618]]).toEqual([102, 100, 99.17, 98.76]);
    expect([ret[0], ret[1], ret[1.414], ret[1.618]]).toEqual([100, 102, 102.83, 103.24]);
  });

  it("is within half a tick of the exact formula on every level, on any tick grid", () => {
    for (const [tick, low, high] of [["0.10", 45000.3, 45123.9], ["0.0001", 0.5123, 0.5301], ["0.0000001", 0.0012345, 0.0012999]] as const) {
      for (const up of [true, false]) {
        for (const orientation of ["extension", "retracement"] as const) {
          const levels = fibLevels({ low, high, up }, orientation, KS, tick);
          const fromLow = up === (orientation === "extension");
          for (const { k, price } of levels) {
            const exact = fromLow ? low + (high - low) * k : high - (high - low) * k;
            expect(Math.abs(price - exact)).toBeLessThanOrEqual(Number(tick) / 2 + 1e-12);
            // on the tick grid, written without float tails
            expect(String(price).split(".")[1]?.length ?? 0).toBeLessThanOrEqual(tick.split(".")[1].replace(/0+$/, "").length);
          }
        }
      }
    }
  });
});

describe("roundToTick", () => {
  it("rounds to the grid without float tails", () => {
    expect(roundToTick(0.1 + 0.2, "0.1")).toBe(0.3);
    expect(roundToTick(102.544, "0.01")).toBe(102.54);
    expect(roundToTick(45123.46, "0.10")).toBe(45123.5);
    expect(roundToTick(17, "5")).toBe(15);
  });
});

describe("candleRange", () => {
  it("takes the direction from the colour; a doji counts as up", () => {
    expect(candleRange(candle(0, 1, 3, 0, 2)).up).toBe(true);
    expect(candleRange(candle(0, 2, 3, 0, 1)).up).toBe(false);
    expect(candleRange(candle(0, 2, 3, 0, 2)).up).toBe(true);
  });
});

describe("autoAnchorIndex", () => {
  const candles = [candle(0, 1, 2, 0, 1), candle(1, 1, 2, 0, 1, false)];
  it("is the last closed candle by default", () => {
    expect(autoAnchorIndex(candles, STEP, STEP + 10, false)).toBe(0);
  });
  it("counts a candle whose time is over as closed even before the exchange says so", () => {
    expect(autoAnchorIndex(candles, STEP, 2 * STEP, false)).toBe(1);
  });
  it("is the newest candle with the forming setting", () => {
    expect(autoAnchorIndex(candles, STEP, STEP + 10, true)).toBe(1);
  });
  it("is −1 without candles", () => {
    expect(autoAnchorIndex([], STEP, 0, false)).toBe(-1);
  });
});

describe("adequateAnchor (doji fallback)", () => {
  const rule = DEFAULTS.fib.doji;
  // 20 candles with a range of 10, so ATR(14) ≈ 10 and 0.15·ATR = 1.5
  const base = Array.from({ length: 20 }, (_, i) => candle(i, 100, 105, 95, 102));

  it("keeps an adequate candle", () => {
    expect(adequateAnchor(base, 19, "0.1", rule)).toEqual({ index: 19, fallback: false });
  });

  it("steps back past a candle with R < 0.15·ATR", () => {
    const candles = [...base, candle(20, 100, 100.6, 99.5, 100.1)];
    expect(adequateAnchor(candles, 20, "0.1", rule)).toEqual({ index: 19, fallback: true });
  });

  it("steps back past a candle with R < 3 ticks, even while ATR warms up", () => {
    const candles = [candle(0, 1, 2, 0.5, 1.5), candle(1, 1, 1.2, 1, 1.1)];
    expect(adequateAnchor(candles, 1, "0.1", rule)).toEqual({ index: 0, fallback: true });
    // exactly 3 ticks is enough
    expect(adequateAnchor([candle(0, 1, 1.3, 1, 1.1)], 0, "0.1", rule)).toEqual({ index: 0, fallback: false });
  });

  it("keeps the candle when nothing adequate is within the look-back", () => {
    const flat = Array.from({ length: 5 }, (_, i) => candle(i, 1, 1.1, 1, 1));
    expect(adequateAnchor(flat, 4, "0.1", rule)).toEqual({ index: 4, fallback: false });
  });
});

describe("autoscaleRange", () => {
  it("covers every level up to 1.618, not 2 or 2.618", () => {
    const levels = fibLevels({ low: 100, high: 102, up: true }, "extension", KS, "0.01");
    expect(autoscaleRange(levels, 1.618)).toEqual({ minValue: 100, maxValue: 103.24 });
    const ret = fibLevels({ low: 100, high: 102, up: true }, "retracement", KS, "0.01");
    expect(autoscaleRange(ret, 1.618)).toEqual({ minValue: 98.76, maxValue: 102 });
  });
});

describe("inZone", () => {
  it("includes the edges in either order", () => {
    expect(inZone(102.83, 103.24, 102.83)).toBe(true);
    expect(inZone(103, 102.83, 103.24)).toBe(true);
    expect(inZone(103.25, 102.83, 103.24)).toBe(false);
  });
});

describe("buildFibGrid", () => {
  const base = Array.from({ length: 20 }, (_, i) => candle(i, 100, 105, 95, 102));
  const forming = candle(20, 102, 103, 101, 102.5, false);
  const input = {
    orientation: "extension" as const, forming: false, manualT: null, tickSize: "0.1", tfMs: STEP, nowMs: 20 * STEP + 1,
    ks: KS, doji: DEFAULTS.fib.doji,
  };

  it("stands on the last closed candle and rebuilds when the forming one closes", () => {
    const candles = [...base, forming];
    expect(buildFibGrid(candles, input)?.index).toBe(19);
    const closed = [...base, { ...forming, closed: true }];
    const grid = buildFibGrid(closed, input);
    expect(grid?.index).toBe(20);
    expect(byK(grid!.levels)[1.618]).toBe(104.2); // 101 + 2 · 1.618 = 104.236
  });

  it("takes a loaded manual anchor, else the auto one", () => {
    const candles = [...base, forming];
    expect(buildFibGrid(candles, { ...input, manualT: 5 * STEP })).toMatchObject({ index: 5, anchor: "manual" });
    expect(buildFibGrid(candles, { ...input, manualT: 999 * STEP })).toMatchObject({ index: 19, anchor: "auto" });
  });

  it("marks a doji fallback", () => {
    const candles = [...base, candle(20, 100, 100.2, 100, 100.1)];
    expect(buildFibGrid(candles, { ...input, nowMs: 21 * STEP })).toMatchObject({ index: 19, anchor: "fallback" });
  });

  it("is null without candles", () => {
    expect(buildFibGrid([], input)).toBeNull();
  });
});
