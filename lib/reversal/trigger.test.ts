import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import type { HtfLevels } from "@/lib/levels/zones";
import { breaksStructure, structureLevel, sweepsAtTop } from "./trigger";
import { candlesAt, MIN, PUMP_AT } from "./testing/pump-fade";

const leg = { up: true, a: { t: PUMP_AT, price: 99.9 }, b: { t: PUMP_AT + 10 * MIN, price: 106 } };
const drop = { up: false, a: { t: PUMP_AT, price: 100.1 }, b: { t: PUMP_AT + 10 * MIN, price: 94 } };
const minutes = (upTo: number, shape = {}) => candlesAt(PUMP_AT + upTo * MIN, 1, 400, shape).closed;

test("a straight move has no higher low: the lowest Low of the last three 1m candles up to the top", () => {
  // the top is minute 14; Lows of 12, 13 and 14: 104.90, 105.25, 105.50
  expect(structureLevel(minutes(15), leg)).toBe(104.9);
  expect(structureLevel(minutes(17), leg)).toBe(104.9); // the candles after the top do not move it
  expect(structureLevel(minutes(15, { down: true }), drop)).toBe(95.1);
});

test("the last higher low once the 1m ZigZag has one: 105.05 of minute 16, confirmed by the bounce of minute 18", () => {
  expect(structureLevel(minutes(18), leg)).toBe(104.9);
  expect(structureLevel(minutes(19), leg)).toBe(105.05);
  expect(structureLevel(minutes(19, { down: true }), drop)).toBe(94.95);
});

test("a low that is not above the one before it is no higher low", () => {
  // minutes 20 to 26 go down to 104.90 and bounce: a lower low than 105.05, so 105.05 stays
  const lower = { 20: [105.55, 105.6, 104.9, 104.95, 40, 0.4], 21: [104.95, 105.6, 104.9, 105.55, 40, 0.5], 22: [105.55, 105.8, 105.5, 105.75, 40, 0.5] } as const;
  const replace = Object.fromEntries(Object.entries(lower).map(([k, v]) => [k, [...v] as [number, number, number, number, number, number]]));
  expect(structureLevel(minutes(23, { replace }), leg)).toBe(105.05);
});

test("no level without candles of the leg", () => {
  expect(structureLevel([], leg)).toBeNull();
  expect(structureLevel(minutes(0), leg)).toBeNull();
});

test("a break is a close beyond the level that is 0.3·ATR₅ away from B", () => {
  expect(breaksStructure(105.04, 105.05, leg, 1)).toBe(true);
  expect(breaksStructure(105.05, 105.05, leg, 1)).toBe(false);
  expect(breaksStructure(105.75, 105.8, leg, 1)).toBe(false); // 0.25 below B
  expect(breaksStructure(105.69, 105.8, leg, 1)).toBe(true);
  expect(breaksStructure(94.96, 94.95, drop, 1)).toBe(true);
});

const five = (t: number, h: number, l: number, c: number): Candle => ({ t, o: c, h, l, c, v: 1, qv: 1, takerBuyQv: 0.5, trades: 1, closed: true });
const levels = (over: Partial<HtfLevels>): HtfLevels => ({ zones: [], ph: null, pl: null, ...over });

test("H22: the top took the stops above the previous day's High and the 5m candle closed back under it", () => {
  const candles = Array.from({ length: 12 }, (_, i) => five(i, 100, 98, 99));
  const swept = [...candles, five(12, 101, 98, 99)];
  const move = { up: true, b: { t: 12, price: 101 } };
  expect(sweepsAtTop(swept, levels({ ph: 100.5 }), move)).toBe(true);
  expect(sweepsAtTop(swept, levels({ ph: 101.5 }), move)).toBe(false);
  expect(sweepsAtTop([...candles, five(12, 101, 98, 100.8)], levels({ ph: 100.5 }), move)).toBe(false); // closed beyond
  expect(sweepsAtTop([...candles, five(12, 101, 98, 100.8), five(13, 100.9, 98, 99)], levels({ ph: 100.5 }), move)).toBe(true); // came back a candle later
  // an older top: another candle took those stops
  expect(sweepsAtTop(swept, levels({ ph: 100.5 }), { up: true, b: { t: 9, price: 102 } })).toBe(false);
  const zone = { lo: 100.2, hi: 100.5, role: "R" as const, strength: 6 };
  expect(sweepsAtTop(swept, levels({ zones: [zone] }), move)).toBe(true);
  expect(sweepsAtTop(swept, levels({ zones: [{ ...zone, strength: 5 }] }), move)).toBe(false);
  expect(sweepsAtTop(swept, null, move)).toBe(false);
});
