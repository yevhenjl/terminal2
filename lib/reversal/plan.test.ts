import { expect, test } from "vitest";
import { breakEven, costShare, paysOff, planCosts, replan, tradePlan, type PlanInput } from "./plan";

/** Leg 99.90 → 106.00, ATR₅ 0.60, tick 0.01, spread 2 bps, risk 10 USDT. */
const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  side: "short", entry: 105, entryT: 1_440_000, a: { t: 0, price: 99.9 }, b: { t: 600_000, price: 106 }, atr: 0.6, tickSize: "0.01", spreadBps: 2,
  anchoredVwap: null, sessionVwap: null, poc: null, zones: [], riskUsdt: 10, takerFeeBps: 5, ...over,
});

test("costs: two taker fees of 5 bps, the spread, and slippage of half the spread + 1 bp", () => {
  expect(costShare(planCosts(2, 5))).toBeCloseTo(0.0014, 12); // 10 + 2 + 2
  expect(costShare(planCosts(null, 5))).toBeCloseTo(0.0013, 12); // 10 + the default slippage of 3
  expect(costShare(planCosts(2, 2))).toBeCloseTo(0.0008, 12); // the trader's own fee: 4 + 2 + 2
  const [own, usual] = [tradePlan(input({ takerFeeBps: 2 }))!, tradePlan(input())!];
  expect(own.rrNet[0]).toBeGreaterThan(usual.rrNet[0]);
  expect(own.sizeQty).toBeGreaterThan(usual.sizeQty);
});

test("a short by hand: SL, takes and size to the tick, R:R with the costs in it", () => {
  const plan = tradePlan(input())!;
  // buffer max(0.25 · 0.6 = 0.15; 3 · 0.01; 2 bps of 105 = 0.021)
  expect(plan.sl).toBeCloseTo(106.15, 9);
  // 106 − 6.1 · 0.382 = 103.6698; − 6.1 · 0.5 = 102.95; − 6.1 · 0.618 = 102.2302
  expect(plan.tp.map((p) => Number(p.toFixed(6)))).toEqual([103.67, 102.95, 102.23]);
  // c = 0.0014 · 105 = 0.147; risk per coin 1.15 + 0.147 = 1.297
  expect(plan.sizeQty).toBeCloseTo(10 / 1.297, 9);
  expect(plan.sizeUsdt).toBeCloseTo((10 / 1.297) * 105, 7);
  expect(plan.rrNet[0]).toBeCloseTo((1.33 - 0.147) / 1.297, 9); // 0.912
  expect(plan.rrNet[1]).toBeCloseTo((2.05 - 0.147) / 1.297, 9); // 1.467
  expect(plan.rrNet[2]).toBeCloseTo((2.77 - 0.147) / 1.297, 9);
  expect(plan).toMatchObject({ side: "short", entry: 105, riskUsdt: 10, timeStopBars: 6, wideStop: false });
  // at the stop the position loses the risk, costs included
  expect(plan.sizeQty * (plan.sl - 105 + 0.147)).toBeCloseTo(10, 9);
});

test("a long is the mirror", () => {
  const plan = tradePlan(input({ side: "long", entry: 95, a: { t: 0, price: 100.1 }, b: { t: 1, price: 94 } }))!;
  expect(plan.sl).toBeCloseTo(93.85, 9);
  expect(plan.tp.map((p) => Number(p.toFixed(6)))).toEqual([96.33, 97.05, 97.77]);
  expect(plan.rrNet[0]).toBeCloseTo((1.33 - 0.133) / (1.15 + 0.133), 9);
  expect(breakEven(plan)).toBeCloseTo(95 * 1.0014, 9);
});

test("the buffer is the largest of ATR, 3 ticks and the spread; the stop stands beyond the furthest wick", () => {
  expect(tradePlan(input({ atr: 0.04 }))!.sl).toBeCloseTo(106.03, 9);
  expect(tradePlan(input({ atr: 0.04, spreadBps: 20 }))!.sl).toBeCloseTo(106.21, 9);
  expect(tradePlan(input({ extreme: 106.3 }))!.sl).toBeCloseTo(106.45, 9);
});

test("a stop further than 2·ATR₅ is marked wide", () => {
  expect(tradePlan(input({ entry: 104.96 }))!.wideStop).toBe(false); // 1.19
  expect(tradePlan(input({ entry: 104.9 }))!.wideStop).toBe(true); // 1.25 > 1.2
});

test("R:R floors: 1.0 at TP1 and 1.5 at TP2, after the costs", () => {
  expect(paysOff({ rrNet: [1, 1.5, 2] })).toBe(true);
  expect(paysOff({ rrNet: [0.99, 1.6, 2] })).toBe(false);
  expect(paysOff({ rrNet: [1.1, 1.49, 2] })).toBe(false);
  // 1.33 to TP1 against 1.15 to the stop would pay without the costs
  expect(paysOff(tradePlan(input())!)).toBe(false);
});

test("the nearest level of each take wins: VWAP from A, session VWAP, POC, the start of the leg", () => {
  expect(tradePlan(input({ anchoredVwap: 104.004, sessionVwap: 103.2, poc: 102.5 }))!.tp).toEqual([104, 103.2, 102.5]);
  // levels the price has passed, or further than the Fib ones, do not count
  expect(tradePlan(input({ anchoredVwap: 105.5, sessionVwap: 101, poc: 104 }))!.tp).toEqual([103.67, 102.95, 102.23]);
  // a session VWAP between the entry and TP1 is not beyond TP1
  expect(tradePlan(input({ sessionVwap: 104 }))!.tp).toEqual([103.67, 102.95, 102.23]);
});

test("a late trigger: a take whose levels are passed goes to the next Fib retracement; past A there is no plan", () => {
  // 106 − 6.1 · 0.786 = 101.2054
  expect(tradePlan(input({ entry: 103.5 }))!.tp).toEqual([102.95, 102.23, 99.9]);
  expect(tradePlan(input({ entry: 102.6 }))!.tp).toEqual([102.23, 101.21, 99.9]);
  expect(tradePlan(input({ entry: 101.5 }))).toBeNull();
});

test("a session VWAP past the start of the leg is no TP2: there would be nothing left for TP3, and no plan", () => {
  // Fib 0.5 is passed, the session VWAP lies past A (99.90): TP2 is the next retracement, 0.786
  const prices = (over: Partial<PlanInput>) => tradePlan(input(over))?.tp.map((p) => Number(p.toFixed(6)));
  expect(prices({ entry: 102.9, sessionVwap: 99.5 })).toEqual([102.23, 101.21, 99.9]);
  expect(prices({ entry: 102.9, sessionVwap: 99.9 })).toEqual([102.23, 101.21, 99.9]);
  expect(prices({ entry: 102.9, sessionVwap: 101.5 })).toEqual([102.23, 101.5, 99.9]);
  expect(prices({ side: "long", entry: 97.1, a: { t: 0, price: 100.1 }, b: { t: 1, price: 94 }, sessionVwap: 100.5 })).toEqual([97.77, 98.79, 100.1]);
});

test("a VWAP that leaves no room for the takes after it is passed over", () => {
  const prices = (over: Partial<PlanInput>) => tradePlan(input(over))?.tp.map((p) => Number(p.toFixed(6)));
  // Fib 0.382 is passed; after the VWAP from A at 101 no retracement is left before A
  expect(prices({ entry: 103.5, anchoredVwap: 101 })).toEqual([102.95, 102.23, 99.9]);
  expect(prices({ entry: 103.5, anchoredVwap: 101, sessionVwap: 99.5 })).toEqual([102.95, 102.23, 99.9]);
  expect(prices({ entry: 103.5, anchoredVwap: 102.5 })).toEqual([102.5, 102.23, 99.9]);
});

test("a take behind a strong HTF Zone goes 2 ticks before it; a weak zone and one behind the takes change nothing", () => {
  const zone = { lo: 102.5, hi: 103, role: "S" as const, strength: 6 };
  expect(tradePlan(input({ zones: [zone] }))!.tp).toEqual([103.67, 103.02, 103.02]);
  expect(tradePlan(input({ zones: [{ ...zone, strength: 5 }] }))!.tp).toEqual([103.67, 102.95, 102.23]);
  expect(tradePlan(input({ zones: [{ ...zone, lo: 98, hi: 99 }] }))!.tp).toEqual([103.67, 102.95, 102.23]);
  // a take between the edge and the 2 ticks: all three go to the same price, none in front of the one before it
  expect(tradePlan(input({ zones: [{ ...zone, lo: 103, hi: 103.66 }] }))!.tp).toEqual([103.68, 103.68, 103.68]);
  const above = { lo: 97, hi: 97.5, role: "R" as const, strength: 8 };
  expect(tradePlan(input({ side: "long", entry: 95, a: { t: 0, price: 100.1 }, b: { t: 1, price: 94 }, zones: [above] }))!.tp).toEqual([96.33, 96.98, 96.98]);
});

test("a coin of a tiny price: the same numbers on its own tick", () => {
  const k = 1e-7; // 105 becomes 0.0000105
  const plan = tradePlan(input({ entry: 105 * k, a: { t: 0, price: 99.9 * k }, b: { t: 1, price: 106 * k }, atr: 0.6 * k, tickSize: "0.000000001" }))!;
  expect(plan.sl / k).toBeCloseTo(106.15, 1);
  expect(plan.tp.map((p) => Number((p / k).toFixed(2)))).toEqual([103.67, 102.95, 102.23]);
  expect(plan.sizeQty * (plan.sl - plan.entry + 0.0014 * plan.entry)).toBeCloseTo(10, 6);
});

test("other lines: R:R, size and the wide stop by the same rules; the same lines give the same plan", () => {
  const plan = tradePlan(input())!;
  expect(replan(plan, {})).toEqual(plan);
  const moved = replan(plan, { sl: 105.5, tp: [104, 102.95, 102.23] });
  // risk per coin 0.5 + 0.147
  expect(moved.sizeQty).toBeCloseTo(10 / 0.647, 9);
  expect(moved.sizeUsdt).toBeCloseTo((10 / 0.647) * 105, 7);
  expect(moved.rrNet[0]).toBeCloseTo((1 - 0.147) / 0.647, 9);
  expect(moved.rrNet[1]).toBeCloseTo((2.05 - 0.147) / 0.647, 9);
  expect(paysOff(moved)).toBe(true);
  expect(replan(plan, { sl: 106.3 }).wideStop).toBe(true); // 1.3 > 2 · 0.6
  // the costs follow the entry
  expect(replan(plan, { entry: 105.1 }).sizeQty).toBeCloseTo(10 / (1.05 + 0.0014 * 105.1), 9);
});
