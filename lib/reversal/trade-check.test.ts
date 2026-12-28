import { expect, test } from "vitest";
import type { Candle, ReversalPlan } from "@/lib/types";
import { planNumbers } from "./plan";
import { checkTrade, minuteAtr, worstMinute, type MarginTier } from "./trade-check";

const TIERS: MarginTier[] = [{ maxNotional: 5_000, rate: 0.01, maxLeverage: 75 }, { maxNotional: 50_000, rate: 0.025, maxLeverage: 20 }];
type In = Parameters<typeof checkTrade>[0];
/** Stop `stopPct` % away; costs of 0.13% of the price unless said otherwise. */
const plan = (side: ReversalPlan["side"], stopPct: number, over: Partial<In> = {}): In => ({
  side, entry: 100, sl: 100 + (side === "long" ? -1 : 1) * stopPct, tp: [100, 100, 100], sizeUsdt: 1000, atr1m: 0.5,
  riskUsdt: 10, sizeQty: 10 / (stopPct + 0.13),
  costs: { feeBps: 10, spreadBps: 0, slippageBps: 3 }, ...over,
});
const check = (p: In, over: Partial<Parameters<typeof checkTrade>[1]> = {}) => checkTrade(p, { tiers: TIERS, depositUsdt: 200, worst: 0.02, ...over });

test.each(["long", "short"] as const)("noise of a %s: the stop in average 1m candles, 3 and 1.5 are the borders", (side) => {
  const noise = (stop: number) => check(plan(side, stop)).noise;
  expect(noise(1.5)).toMatchObject({ level: "ok", ratio: expect.closeTo(3) });
  expect(noise(1.49).level).toBe("warn");
  expect(noise(0.75).level).toBe("warn");
  expect(noise(0.74).level).toBe("bad");
  // where a quiet stop begins, away from the entry
  expect(noise(0.4).quietFrom).toBeCloseTo(side === "long" ? 98.5 : 101.5);
});

test("the quiet stop is rounded away from the entry", () => {
  expect(check(plan("long", 0.4, { atr1m: 0.4999, entry: 100.01, sl: 99.61 })).noise.quietFrom).toBe(98.51);
  expect(check(plan("short", 0.4, { atr1m: 0.5001, entry: 100.01, sl: 100.41 })).noise.quietFrom).toBe(101.52);
});

test("without the 1m candles the noise is unknown, never fine", () => {
  for (const atr1m of [null, undefined, 0]) expect(check(plan("long", 5, { atr1m })).noise).toEqual({ level: "warn", ratio: null, quietFrom: null });
});

test("HOME of run 1: a stop of 1% in 1m candles of 1.25% is noise", () => {
  expect(check(plan("long", 1, { atr1m: 1.25 })).noise).toMatchObject({ level: "bad", ratio: expect.closeTo(0.8) });
});

test("margin: the highest leverage whose isolated liquidation lies past the stop, 20% to spare", () => {
  // ZEC of run 1: 0.67% to the stop, 1% maintenance
  expect(check(plan("long", 0.67)).margin).toEqual({ level: "ok", safe: 55, needed: 5 });
  // 1 / (1.2 · 0.1 + 0.01) = 7.69, and the position needs ×10
  expect(check(plan("short", 10), { depositUsdt: 100 }).margin).toEqual({ level: "bad", safe: 7, needed: 10 });
  expect(check(plan("short", 10), { depositUsdt: 143 }).margin).toEqual({ level: "ok", safe: 7, needed: 7 });
});

test("margin: the rate and the leverage of the tier the size falls in, the last one beyond them all", () => {
  expect(check(plan("long", 0.1)).margin.safe).toBe(75);
  expect(check(plan("long", 0.1, { sizeUsdt: 5_000 })).margin.safe).toBe(75);
  expect(check(plan("long", 0.1, { sizeUsdt: 5_001 })).margin.safe).toBe(20);
  expect(check(plan("long", 0.1, { sizeUsdt: 1e9 })).margin.safe).toBe(20);
  expect(check(plan("long", 95)).margin.safe).toBe(1);
});

test("margin: no deposit or no tiers is not fine", () => {
  expect(check(plan("long", 0.67), { depositUsdt: 0 }).margin).toEqual({ level: "warn", safe: 55, needed: null });
  expect(check(plan("long", 0.67), { tiers: null }).margin).toEqual({ level: "warn", safe: null, needed: 5 });
  expect(check(plan("long", 0.67), { tiers: [] }).margin.safe).toBeNull();
});

test("costs as a share of the stop: 20% and a third are the borders, and the wins they ask for at 1:1", () => {
  const costs = (stop: number) => check(plan("long", stop)).costs;
  expect(costs(0.65)).toEqual({ level: "ok", share: expect.closeTo(0.2), hitRate: expect.closeTo(0.6) });
  expect(costs(0.64).level).toBe("warn");
  expect(costs(0.39)).toEqual({ level: "warn", share: expect.closeTo(1 / 3), hitRate: expect.closeTo(2 / 3) });
  expect(costs(0.38).level).toBe("bad");
  // dearer than the stop: no share of wins pays
  expect(costs(0.1)).toMatchObject({ level: "bad", hitRate: 1 });
});

test.each(["long", "short"] as const)("TP1 of a %s: the share of trades that has to reach it, next to that of a random entry", (side) => {
  const d = side === "long" ? 1 : -1;
  const tp1 = (stop: number, take: number) => check(plan(side, stop, { tp: [100 + d * take, 100 + d * 20, 100 + d * 30] })).tp1;
  // half of the way to the stop, costs of 3.5% of it: the trades of the signal bot
  expect(tp1(3.71, 1.855)).toEqual({ level: "warn", needed: expect.closeTo(0.69, 2), chance: expect.closeTo(2 / 3) });
  // as far as the stop, costs of 20% of it: what the costs row asks for at 1:1
  expect(tp1(0.65, 0.65)).toEqual({ level: "ok", needed: expect.closeTo(0.6), chance: expect.closeTo(0.5) });
  expect(tp1(0.65, 0.64).level).toBe("warn");
  // nearer than the costs, at the entry or on the wrong side of it: no share of trades pays
  for (const take of [0.13, 0.1, 0, -1]) expect(tp1(0.65, take)).toMatchObject({ level: "bad", needed: 1 });
  expect(tp1(0.65, 0.14).level).toBe("warn");
});

test("the share TP1 needs is the one its R:R after costs pays at", () => {
  const p = plan("long", 2, { tp: [103, 104, 105] });
  const { rrNet } = planNumbers({ side: p.side, entry: p.entry, sl: p.sl, tp: p.tp, cost: 0.0013, riskUsdt: 10 });
  expect(check(p).tp1.needed).toBeCloseTo(1 / (1 + rrNet[0]));
});

test.each(["long", "short"] as const)("jump of a %s: what a fill one percent past the stop loses, on a coin that had such a minute", (side) => {
  const d = side === "long" ? 1 : -1;
  const sl = 100 - d * 0.5;
  // 98.505 and 101.505, with the one decimal of the plan's prices and away from the entry
  const { jump } = check(plan(side, 0.5), { worst: 0.05 });
  expect(jump).toEqual({ level: "bad", worst: 0.05, price: side === "long" ? 98.5 : 101.6, lossUsdt: expect.closeTo(10 + (10 / 0.63) * sl * 0.01) });
  // the further the stop, the smaller the position and the less the same jump costs
  expect(check(plan(side, 3)).jump).toMatchObject({ level: "warn", lossUsdt: expect.closeTo(10 + (10 / 3.13) * (100 - d * 3) * 0.01) });
});

test("jump: red from where it doubles the loss, calm below a minute of 1%, unknown is not fine", () => {
  expect(check(plan("long", 0.86)).jump.level).toBe("bad"); // 99.14 · 1% = 0.991 against 0.99
  expect(check(plan("long", 0.87)).jump.level).toBe("warn");
  expect(check(plan("long", 0.5), { worst: 0.01 }).jump.level).toBe("bad");
  expect(check(plan("long", 0.5), { worst: 0.0099 }).jump).toMatchObject({ level: "ok", worst: 0.0099 });
  expect(check(plan("long", 5), { worst: null }).jump).toMatchObject({ level: "warn", worst: null });
});

const MIN = 60_000;
const minutes = (n: number, range: (i: number) => number): Candle[] => Array.from({ length: n }, (_, i) => ({
  t: i * MIN, o: 100, h: 100 + range(i), l: 100, c: 100, v: 1, qv: 100, takerBuyQv: 50, trades: 1, closed: true,
}));

test("the average 1m candle: the 14 that closed before the entry", () => {
  const candles = minutes(30, (i) => (i < 6 ? 9 : i < 20 ? 0.5 : 7));
  expect(minuteAtr(candles, 20 * MIN)).toBeCloseTo(0.5);
  // the minute of the entry has not closed yet
  expect(minuteAtr(candles, 20 * MIN + 30_000)).toBeCloseTo(0.5);
});

test("too few 1m candles, old ones or none: unknown", () => {
  expect(minuteAtr([], 20 * MIN)).toBeNull();
  expect(minuteAtr(minutes(13, () => 1), 13 * MIN)).toBeNull();
  expect(minuteAtr(minutes(20, () => 1), 60 * MIN)).toBeNull();
  expect(minuteAtr(minutes(20, () => 0), 20 * MIN)).toBeNull();
});

const DAY = 1440;

test("the sharpest minute of the 24 hours before the entry, against the side of the trade", () => {
  // a rise of 9% too long ago, one of 4%, a fall of 2%, and a rise of 7% in the minute of the entry
  const candles = minutes(DAY + 11, (i) => (i === 9 ? 9 : i === 10 ? 4 : i === DAY + 10 ? 7 : 0.1));
  candles[500] = { ...candles[500], l: 98 };
  expect(worstMinute(candles, (DAY + 10) * MIN, "short")).toBeCloseTo(0.04);
  expect(worstMinute(candles, (DAY + 10) * MIN + 30_000, "long")).toBeCloseTo(0.02);
  expect(worstMinute(candles, (DAY + 11) * MIN, "short")).toBeCloseTo(0.07);
});

test("less than 24 hours of minutes: unknown", () => {
  expect(worstMinute([], DAY * MIN, "long")).toBeNull();
  expect(worstMinute(minutes(DAY - 1, () => 1), (DAY - 1) * MIN, "long")).toBeNull();
  expect(worstMinute(minutes(DAY, () => 1), DAY * MIN, "short")).toBeCloseTo(0.01);
});
