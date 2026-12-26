import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import {
  contextText, findBlocks, findBreaks, findEquals, placeInRange, shownStructure, tradeContextText, trendSide, type EqualLevel,
} from "./structure";

const M15 = 900_000;
type Over = Partial<Candle>;
/** Flat candles around 100, `h` 100.5 and `l` 99.5, with some of them replaced. */
const bars = (n: number, over: Record<number, Over> = {}): Candle[] =>
  Array.from({ length: n }, (_, i) => ({ t: i * M15, o: 100, h: 100.5, l: 99.5, c: 100, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true, ...over[i] }));
/** The same market upside down around 100. */
const flipped = (candles: Candle[]): Candle[] => candles.map((c) => ({ ...c, o: 200 - c.o, h: 200 - c.l, l: 200 - c.h, c: 200 - c.c }));

const EQL = { 30: { l: 98 }, 40: { l: 98.1 } };
const lows = (candles: Candle[]) => findEquals(candles).filter((l) => l.edge === "low");

test("EQL: two lows within 0.25 ATR, at the outer one of them; the mirror gives EQH", () => {
  const candles = bars(50, EQL);
  expect(findEquals(candles)).toEqual([{ key: `low:${30 * M15}`, edge: "low", price: 98, t: 30 * M15, swept: null }]);
  expect(findEquals(flipped(candles))).toEqual([{ key: `high:${30 * M15}`, edge: "high", price: 102, t: 30 * M15, swept: null }]);
});

test("no EQL: too far apart in price, too close in time, the second low not known yet, or too old", () => {
  expect(lows(bars(50, { 30: { l: 98 }, 40: { l: 98.6 } }))).toEqual([]);
  expect(lows(bars(50, { 30: { l: 98 }, 32: { l: 98 } }))).toEqual([]);
  expect(lows(bars(42, EQL))).toEqual([]);
  expect(lows(bars(43, EQL))).toHaveLength(1);
  expect(lows(bars(30 + 97, EQL))).toHaveLength(1);
  expect(lows(bars(30 + 98, EQL))).toEqual([]);
});

test("three equal lows are one level", () => {
  expect(lows(bars(60, { ...EQL, 50: { l: 98.05 } }))).toMatchObject([{ price: 98.05, swept: null }]);
});

test("the sweep: a wick beyond both and a close back by this candle or the next one; later it is no sweep", () => {
  const swept = (over: Record<number, Over>, n = 56) => lows(bars(n, { ...EQL, ...over }));
  expect(swept({ 51: { l: 97.5, c: 99 } })).toMatchObject([{ price: 98, key: `low:swept:${51 * M15}`, swept: { t: 51 * M15, at: 52 * M15, bos: null } }]);
  expect(swept({ 51: { l: 97.5, c: 97.8 } })).toMatchObject([{ swept: { t: 51 * M15, at: 53 * M15 } }]);
  expect(swept({ 51: { l: 97.5, c: 97.8 }, 52: { l: 97.6, c: 97.9 } })).toEqual([]);
  // not a sweep yet: the candle after it has not closed
  expect(swept({ 51: { l: 97.5, c: 97.8 } }, 52)).toEqual([]);
  // told of for 16 candles
  expect(swept({ 51: { l: 97.5, c: 99 } }, 67)).toHaveLength(1);
  expect(swept({ 51: { l: 97.5, c: 99 } }, 68)).toEqual([]);
});

test("BOS after the sweep: a close over the high known then, within 16 candles, the low of the sweep unbroken", () => {
  const base = { ...EQL, 45: { h: 101.5 }, 51: { l: 97.5, c: 99 } };
  const bos = (over: Record<number, Over>, n = 60) => lows(bars(n, { ...base, ...over }))[0]?.swept?.bos;
  expect(bos({ 54: { h: 102.2, c: 102 } })).toEqual({ price: 101.5, from: 45 * M15, at: 55 * M15 });
  expect(bos({ 54: { h: 102.2, c: 101.4 } })).toBeNull(); // a wick is no break
  expect(bos({ 53: { l: 97.4 }, 54: { h: 102.2, c: 102 } })).toBeNull();
  const mirror = findEquals(flipped(bars(60, { ...base, 54: { h: 102.2, c: 102 } }))).find((l) => l.edge === "high");
  expect(mirror?.swept?.bos).toEqual({ price: 98.5, from: 45 * M15, at: 55 * M15 });
});

test("breaks: a close beyond the last pivot, once a pivot; the last one is the side of the trend", () => {
  const candles = bars(40, { 10: { h: 103 }, 15: { h: 104, c: 103.5 }, 17: { h: 104, c: 103.8 }, 25: { l: 97 }, 30: { l: 96, c: 96.5 } });
  expect(findBreaks(candles)).toEqual([
    { dir: 1, price: 103, from: 10 * M15, t: 15 * M15 }, { dir: -1, price: 97, from: 25 * M15, t: 30 * M15 },
  ]);
  expect(trendSide(candles)).toBe(-1);
  expect(trendSide(flipped(candles))).toBe(1);
  expect(trendSide(candles.slice(0, 30))).toBe(1);
  expect(trendSide(bars(40))).toBeNull();
  // the pivot is known two candles later: a close beyond it before that breaks nothing
  expect(findBreaks(bars(20, { 10: { h: 103 }, 11: { h: 102.9, c: 102.5 } }))).toEqual([]);
});

const RISE = { 10: { h: 102 }, 18: { o: 100, c: 99, l: 98.5, h: 100.2 }, 19: { o: 99, c: 99.5, l: 98 }, 24: { h: 102.6, c: 102.5 } };

test("Order Block: the last falling candle at the low the break up started from; it lives until a close beyond it or 240 candles", () => {
  const block = { key: `low:${18 * M15}`, edge: "low", lo: 98.5, hi: 100.2, t: 18 * M15 };
  expect(findBlocks(bars(30, RISE))).toEqual([block]);
  expect(findBlocks(bars(24, RISE))).toEqual([]); // no break yet
  expect(findBlocks(bars(30, { ...RISE, 27: { l: 98, c: 98.6 } }))).toEqual([block]);
  expect(findBlocks(bars(30, { ...RISE, 27: { l: 98, c: 98.4 } })).filter((b) => b.edge === "low")).toEqual([]);
  expect(findBlocks(bars(24 + 240, RISE))).toHaveLength(1);
  expect(findBlocks(bars(24 + 241, RISE))).toEqual([]);
  expect(findBlocks(flipped(bars(30, RISE)))).toMatchObject([{ edge: "high", lo: 99.8, hi: 101.5 }]);
});

test("the place in the range of 72 closed candles, kept within 0 and 1; unknown with fewer", () => {
  const range = bars(80, { 1: { h: 500 }, 20: { h: 110 }, 30: { l: 90 } });
  expect(placeInRange(range, 95)).toBe(0.25);
  expect([placeInRange(range, 80), placeInRange(range, 120)]).toEqual([0, 1]);
  expect(placeInRange(range.slice(-71), 95)).toBeNull();
});

test("shown: the two nearest whole levels an edge, every sweep, the last breaks with the one that answered a sweep, the nearest blocks", () => {
  const level = (price: number, over: Partial<EqualLevel> = {}): EqualLevel => ({ key: `low:${price}`, edge: "low", price, t: 0, swept: null, ...over });
  const breaks = [1, 2, 3, 4].map((k) => ({ dir: 1 as const, price: k, from: 0, t: k * M15 }));
  const swept = level(97, { swept: { t: 0, at: M15, bos: { price: 1, from: 0, at: 2 * M15 } } });
  const block = (lo: number) => ({ key: `low:${lo}`, edge: "low" as const, lo, hi: lo + 1, t: 0 });
  const shown = shownStructure({ equals: [level(90), level(98), level(95), swept], breaks, blocks: [block(80), block(96)], h1: bars(72), d1: 1, h4: null }, 100);
  expect(shown.equals.map((l) => l.price)).toEqual([98, 95, 97]);
  expect(shown.breaks.map((b) => b.price)).toEqual([2, 3, 4, 1]);
  expect(shown.blocks).toEqual([block(96)]);
  expect(shown.context).toEqual({ d1: 1, h4: null, place: 0.5 });
});

test("the texts", () => {
  expect(contextText({ d1: 1, h4: -1, place: 0.32 })).toBe("D1 ▲ · 4ч ▼ · discount 32%");
  expect(contextText({ d1: null, h4: 1, place: 0.504 })).toBe("D1 — · 4ч ▲ · середина 50%");
  expect(contextText({ d1: 1, h4: 1, place: null })).toBe("D1 ▲ · 4ч ▲");
  expect(tradeContextText({ d1: 1, h4: -1, place: 0.32 }, "long")).toBe("D1 за, 4ч против, вход в discount");
  expect(tradeContextText({ d1: 1, h4: -1, place: 0.8 }, "short")).toBe("D1 против, 4ч за, вход в premium");
  expect(tradeContextText({ d1: null, h4: null, place: null }, "short")).toBe("D1 не ясен, 4ч не ясен, диапазон 72 ч неизвестен");
});
