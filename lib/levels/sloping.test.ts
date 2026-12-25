import { describe, expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { findSloping, linePrice, shownSloping, slopingLabel, type SlopingLine } from "./sloping";

const H4 = 14_400_000;
const T0 = 1_800_000_000_000 - (1_800_000_000_000 % H4);
type Bar = Partial<Pick<Candle, "o" | "h" | "l" | "c">>;

/**
 * `n` flat 4h candles of 100 ± 0.5 (ATR 1) with `bars` put in. `low`: the same market upside down, so rising lows stand
 * where the falling highs were.
 */
function market(edge: "high" | "low", n: number, bars: Record<number, Bar>): Candle[] {
  return Array.from({ length: n }, (_, k) => {
    const b = { o: 100, h: 100.5, l: 99.5, c: 100, ...bars[k] };
    const [o, h, l, c] = edge === "high" ? [b.o, b.h, b.l, b.c] : [200 - b.o, 200 - b.l, 200 - b.h, 200 - b.c];
    return { t: T0 + k * H4, o, h, l, c, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true };
  });
}
/** The line 110 − 0.1·k, touched by the highs at `at`. */
const y = (k: number) => 110 - 0.1 * k;
const touched = (at: number[]) => Object.fromEntries(at.map((k) => [k, { h: y(k) }])) as Record<number, Bar>;
const THREE = touched([10, 25, 40]);
const lines = (candles: Candle[], price = candles.at(-1)!.c): SlopingLine[] => {
  const closed = candles.filter((c) => c.closed);
  return shownSloping(findSloping(closed), candles, price);
};

describe.each(["high", "low"] as const)("the %s edge", (edge) => {
  const at = (k: number) => (edge === "high" ? y(k) : 200 - y(k));
  const run = (n: number, bars: Record<number, Bar>) => lines(market(edge, n, bars));

  test("three touches make a line, two do not; a touch may miss it by 0.25 ATR", () => {
    const [line, ...rest] = run(60, THREE);
    expect(rest).toEqual([]);
    expect(line).toMatchObject({ edge, touches: 3, brokenAt: null, left: false });
    expect(linePrice(line, T0 + 60 * H4)).toBeCloseTo(at(60), 6);
    expect(run(60, touched([10, 40]))).toEqual([]);
    expect(run(60, { ...touched([10, 40]), 25: { h: y(25) - 0.2 } })).toHaveLength(1);
    expect(run(60, { ...touched([10, 40]), 25: { h: y(25) - 0.3 } })).toEqual([]);
  });

  test("a wick over the line leaves it whole, a close beyond it before now ends it", () => {
    expect(run(60, { ...THREE, 50: { h: y(50) + 0.2 } }).map((l) => l.brokenAt)).toEqual([null]);
    // a close beyond the line without a break: the candle went the other way
    expect(run(60, { ...THREE, 50: { o: 106, h: 106.2, c: y(50) + 0.5 } })).toEqual([]);
  });

  test("only a slope of an ATR and more counts, and only towards the price", () => {
    const line = (step: number) => Object.fromEntries([10, 25, 40].map((k) => [k, { h: 105 + step * k }]));
    expect(run(60, line(0.05))).toEqual([]);
    expect(run(60, line(-0.01))).toEqual([]);
    expect(run(60, line(-0.03))).toHaveLength(1);
  });

  test("a 4h close 0.15 ATR beyond breaks it: it stays for 48 hours, until a close goes back through it", () => {
    const over = (k: number, by: number): Bar => ({ o: 100, h: y(k) + by + 0.1, c: y(k) + by });
    const stay = (from: number, to: number) => Object.fromEntries(Array.from({ length: to - from }, (_, i) => [from + i, { o: 105, h: 105.5, l: 104.5, c: 105 }]));
    expect(run(61, { ...THREE, 60: over(60, 0.14) })).toEqual([]); // neither whole nor broken
    expect(run(61, { ...THREE, 60: over(60, 0.2) })).toMatchObject([{ edge, touches: 3, brokenAt: T0 + 61 * H4, left: false }]);
    expect(run(72, { ...THREE, 60: over(60, 1), ...stay(61, 72) }).filter((l) => l.brokenAt !== null)).toHaveLength(1);
    expect(run(73, { ...THREE, 60: over(60, 1), ...stay(61, 73) }).filter((l) => l.brokenAt !== null)).toEqual([]);
    const back = (by: number) => run(62, { ...THREE, 60: over(60, 1), 61: { o: 105, h: 105, c: y(61) - by } }).filter((l) => l.brokenAt !== null);
    expect(back(0.3)).toHaveLength(1);
    expect(back(0.5)).toEqual([]);
  });

  test("left: the price was 0.35 ATR beyond it after the break, the forming candle included", () => {
    const broken = { ...THREE, 60: { o: 100, h: y(60) + 0.3, c: y(60) + 0.2 } };
    const left = (h: number) => {
      const candles = market(edge, 62, { ...broken, 61: { o: 104, h, c: 104 } });
      candles[61].closed = false;
      return lines(candles).find((l) => l.brokenAt !== null)?.left;
    };
    expect([left(y(61) + 0.3), left(y(61) + 0.4)]).toEqual([false, true]);
  });
});

test("the key and the numbers of a broken line stay the same while candles come", () => {
  const bars = { ...THREE, 60: { o: 100, h: 106, c: 105 }, ...Object.fromEntries([61, 62, 63, 64].map((k) => [k, { o: 105, h: 105.5, l: 104.5, c: 105 }])) };
  const of = (n: number) => {
    const { key, t1, p1, slope, atr, touches, brokenAt } = lines(market("high", n, bars)).find((l) => l.brokenAt !== null)!;
    return { key, t1, p1, slope, atr, touches, brokenAt };
  };
  expect(of(65)).toEqual(of(61));
});

test("at most two whole lines an edge, the nearest to the price; lines that nearly meet there are one", () => {
  // three lines of their own: down from 10, 25, 40 (104 at the end), and two higher ones of other pivots
  const far = (base: number, at: number[]) => Object.fromEntries(at.map((k) => [k, { h: base - 0.2 * k }]));
  const candles = market("high", 80, { ...touched([20, 35, 50]), ...far(125, [5, 14, 29]), ...far(135, [8, 17, 32]) });
  const found = lines(candles);
  expect(found.length).toBeLessThanOrEqual(2);
  const prices = found.map((l) => linePrice(l, candles.at(-1)!.t));
  expect(prices).toEqual([...prices].sort((a, b) => a - b));
  for (const [i, p] of prices.entries()) for (const q of prices.slice(i + 1)) expect(Math.abs(p - q)).toBeGreaterThanOrEqual(0.5 * found[0].atr);
});

test("too few candles give no lines", () => {
  expect(lines(market("high", 12, touched([3, 6, 9])))).toEqual([]);
  expect(shownSloping(findSloping([]), [], 100)).toEqual([]);
});

test("the label counts the touches in Russian and never speaks of an entry", () => {
  const of = (touches: number, brokenAt: number | null = null) => slopingLabel({ touches, brokenAt });
  expect([of(3), of(4), of(5), of(11), of(21, 1)]).toEqual([
    "4ч наклонная, 3 касания", "4ч наклонная, 4 касания", "4ч наклонная, 5 касаний", "4ч наклонная, 11 касаний", "4ч наклонная, 21 касание, пробита",
  ]);
});
