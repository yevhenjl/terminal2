import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { contextAt } from "./use-trade-context";

const HOUR = 3_600_000;
const ENTRY = 1000 * 24 * HOUR;
/** Flat candles around 100; the last one closes `after` ms past the entry. */
const bars = (ms: number, n: number, after: number, over: Record<number, Partial<Candle>> = {}): Candle[] => Array.from({ length: n }, (_, i) => ({
  t: ENTRY + after - (n - i) * ms, o: 100, h: 101, l: 99, c: 100, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true, ...over[i],
}));
const up = { 5: { h: 103 }, 10: { h: 104, c: 103.5 } };

test("the side of 1d and 4h and the place of the entry", () => {
  const h1 = bars(HOUR, 73, 0, { 40: { l: 90, h: 110 } });
  expect(contextAt({ h1, h4: bars(4 * HOUR, 30, 0, up), d1: bars(24 * HOUR, 30, 0) }, ENTRY, 95)).toEqual({ d1: null, h4: 1, place: 0.25 });
});

test("a candle that closes after the entry is not read", () => {
  // the break is in the last candle, the widest hour too
  const late = { 5: { h: 103 }, 29: { h: 104, c: 103.5 } };
  const h1 = bars(HOUR, 73, HOUR / 2, { 72: { h: 200 } });
  expect(contextAt({ h1, h4: bars(4 * HOUR, 30, HOUR, late), d1: bars(24 * HOUR, 30, HOUR, late) }, ENTRY, 100)).toEqual({ d1: null, h4: null, place: 0.5 });
  expect(contextAt({ h1, h4: bars(4 * HOUR, 30, 0, late), d1: bars(24 * HOUR, 30, 0, late) }, ENTRY, 100)).toEqual({ d1: 1, h4: 1, place: 0.5 });
});
