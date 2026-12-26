import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { atr5, M5_MS, recentLegs } from "./leg";
import { manualPlan, singleTake, type ManualInput } from "./manual";
import { minuteLevels, paysOff, tradePlan } from "./plan";
import { candlesAt, MIN, priceAt, PUMP_AT, type Shape } from "./testing/pump-fade";
import { ReversalTracker } from "./tracker";
import { minuteAtr } from "./trade-check";

/** The pump-and-fade fixture up to a minute, as the calculator loads it. */
function at(minute: number, shape: Shape = {}): Pick<ManualInput, "candles5m" | "candles1m" | "entryT"> {
  const entryT = PUMP_AT + minute * MIN;
  const all = (step: number, limit: number) => {
    const { closed, forming } = candlesAt(entryT, step, limit, shape);
    return forming ? [...closed, forming] : closed;
  };
  return { candles5m: all(5, 299), candles1m: all(1, 1499), entryT };
}
const RULES = { tickSize: "0.01", spreadBps: 2, takerFeeBps: 5, riskUsdt: 10, zones: [] };

/** 5m candles from closes; each opens at the last close, with 0.1 of wick. */
const series = (closes: readonly number[]): Candle[] => closes.map((c, i) => {
  const o = closes[i - 1] ?? c;
  return { t: i * M5_MS, o, h: Math.max(o, c) + 0.1, l: Math.min(o, c) - 0.1, c, v: 1, qv: 100, takerBuyQv: 50, trades: 1, closed: true };
});

test("the entry and the stop of a Trigger give the very plan of the server", () => {
  const tracker = new ReversalTracker();
  for (let ms = PUMP_AT; ms <= PUMP_AT + 24 * MIN; ms += 1000) {
    const m5 = candlesAt(ms, 5, 130);
    tracker.step("XUSDT", {
      closed5m: m5.closed, forming5m: m5.forming, price: priceAt(ms), impulse: null, oneMinute: "ok", candles1m: candlesAt(ms, 1, 1499), levels: null,
      liquidations: { long: 0, short: 0 }, cascadeUsdt: 100_000, funding8hPct: null, btcChg15mPct: 0, oiChangeSince: () => null,
      ...RULES,
    }, true, ms);
  }
  const server = tracker.row("XUSDT")!.plan!;
  expect(server.entry).toBe(104.8);
  const manual = manualPlan({ ...at(24), ...RULES, entry: server.entry, sl: server.sl })!;
  expect(manual.takes).toBe("leg");
  expect(manual.plan.atr).toBeCloseTo(server.atr, 2); // Wilder's average over 299 candles and over 130
  expect({ ...manual.plan, atr: 0 }).toEqual({ ...server, atr: 0 });
});

test("the numbers are those of the pure plan function on the same inputs", () => {
  const market = at(24);
  const atr = atr5(market.candles5m.filter((k) => k.closed))!;
  const zones = [{ lo: 103, hi: 103.2, role: "S" as const, strength: 7 }];
  for (const sl of [105.01, 105.4, 106.17, 108]) {
    const { plan } = manualPlan({ ...market, ...RULES, zones, entry: 104.8, sl })!;
    const { a, b } = recentLegs(market.candles5m, true)[0];
    expect(plan).toEqual(tradePlan({
      ...RULES, zones, side: "short", entry: 104.8, entryT: market.entryT, a, b, sl, atr, atr1m: minuteAtr(market.candles1m, market.entryT),
      ...minuteLevels(market.candles1m, { a, b, atr, entryT: market.entryT }),
    }));
    expect(plan.sl).toBe(sl);
    expect(plan.tp).toEqual([103.68, 103.22, 103.22]); // two ticks before the zone
  }
});

test("the stop tells the side; a long takes back the last fall", () => {
  const down = at(24, { down: true });
  const { plan, takes } = manualPlan({ ...down, ...RULES, entry: 95.2, sl: 94.6 })!;
  expect([plan.side, takes, plan.anchorA.price, plan.anchorB.price]).toEqual(["long", "leg", 100.1, 94]);
  expect(plan.tp).toEqual([96.32, 97.05, 97.77]);
  // by hand: c = 0.0014 · 95.2; the size loses 10 USDT at the stop with the costs in it
  const costs = 0.0014 * 95.2;
  expect(plan.sizeQty).toBeCloseTo(10 / (0.6 + costs), 9);
  expect(plan.rrNet[0]).toBeCloseTo((1.12 - costs) / (0.6 + costs), 9);
  expect(manualPlan({ ...at(24), ...RULES, entry: 104.8, sl: 104 })!.plan.side).toBe("long");
});

test("nothing after the entry is read: the same candle gives the same plan later", () => {
  const early = manualPlan({ ...at(15), ...RULES, entry: 105.5, sl: 106.3 })!;
  expect(early.plan.anchorB).toEqual({ t: PUMP_AT + 10 * MIN, price: 106 });
  expect(early.plan.entryT).toBe(PUMP_AT + 15 * MIN);
});

test("a leg that the price has passed gives way to an older one", () => {
  // up from 90 to 110, back to 100, up to 103, and 99.5 now: of the last rise nothing is left for a short
  const ramp = (from: number, to: number, n: number) => Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 1)) / n);
  const candles5m = series([...ramp(90, 90.5, 15), ...ramp(90.5, 110, 10), ...ramp(110, 100, 8), ...ramp(100, 103, 4), ...ramp(103, 99.5, 4)]);
  const { plan, takes } = manualPlan({ ...RULES, candles5m, candles1m: [], entryT: candles5m.length * M5_MS, entry: 99.5, sl: 100.5 })!;
  expect([takes, plan.anchorB.price]).toEqual(["leg", 110.1]);
  expect(plan.tp.every((p, i) => p < (plan.tp[i - 1] ?? 99.5))).toBe(true);
});

test("no leg against the trade: the takes are 1R, 2R and 3R after costs, and the plan pays", () => {
  const candles5m = series(Array.from({ length: 40 }, (_, i) => 80 + i * 0.5));
  const input = { ...RULES, spreadBps: null, candles5m, candles1m: [], entryT: 40 * M5_MS, entry: 100, sl: 99 };
  const { plan, takes } = manualPlan(input)!;
  expect(takes).toBe("r");
  // c = 0.13, the risk 1.13 a coin: 100 + 1.13 + 0.13 = 101.26, and the first tick past it
  expect(plan.tp).toEqual([101.27, 102.4, 103.53]);
  plan.rrNet.forEach((r, i) => { expect(r).toBeGreaterThanOrEqual(i + 1); expect(r).toBeLessThan(i + 1.02); });
  expect(paysOff(plan)).toBe(true);
  // a strong zone ahead of them holds them back too
  expect(manualPlan({ ...input, zones: [{ lo: 102, hi: 103, role: "R", strength: 6 }] })!.plan.tp).toEqual([101.27, 101.98, 101.98]);
  // a price cannot go under zero
  const falling = { ...input, candles5m: series(Array.from({ length: 40 }, (_, i) => 120 - i * 0.5)) };
  expect(manualPlan({ ...falling, entry: 1, sl: 1.8 })!.plan.tp).toEqual([0.19, 0.01, 0.01]);
});

test("no plan with the stop on the entry, or before there is an ATR₅", () => {
  expect(manualPlan({ ...at(24), ...RULES, entry: 104.8, sl: 104.8004 })).toBeNull();
  expect(manualPlan({ ...at(24), ...RULES, entry: 104.8, sl: 106, candles5m: at(24).candles5m.slice(-10) })).toBeNull();
});

test("the average 1m candle before the entry goes with the plan, by a leg or in R; null without the 1m candles", () => {
  const market = at(24);
  const known = minuteAtr(market.candles1m, market.entryT)!;
  expect(known).toBeGreaterThan(0);
  expect(manualPlan({ ...market, ...RULES, entry: 104.8, sl: 105.4 })!.plan.atr1m).toBe(known);
  // a steady rise has no leg against a long
  const candles5m = series(Array.from({ length: 40 }, (_, i) => 80 + i * 0.5));
  const inR = manualPlan({ ...RULES, spreadBps: null, candles5m, candles1m: market.candles1m, entryT: market.entryT, entry: 100, sl: 99 })!;
  expect(inR).toMatchObject({ takes: "r", plan: { atr1m: known } });
  expect(manualPlan({ ...market, candles1m: [], ...RULES, entry: 104.8, sl: 105.4 })!.plan.atr1m).toBeNull();
});

test("«Одним тейком»: one take of 2R after costs whatever leg or zone there is, held for 4 hours", () => {
  const market = at(24);
  const zones = [{ lo: 103, hi: 103.2, role: "S" as const, strength: 7 }];
  const { plan, takes } = manualPlan({ ...market, ...RULES, zones, entry: 104.8, sl: 105.4, exitMode: "single" })!;
  expect(takes).toBe("single");
  // c = 0.0014 · 104.8 = 0.14672, the risk 0.74672: 104.8 − 2 · 0.74672 − 0.14672 = 103.15984, and the first tick past it
  expect(plan).toMatchObject({ side: "short", exit: "single", tp: [103.15, 103.15, 103.15], timeStopBars: 48 });
  expect(plan.rrNet[0]).toBeGreaterThanOrEqual(2);
  expect(plan.rrNet[0]).toBeLessThan(2.02);
  expect(paysOff(plan)).toBe(true);
  expect(manualPlan({ ...market, ...RULES, entry: 104.8, sl: 105.4, exitMode: "split" })!.plan.exit).toBeUndefined();
});

test("a single take of any R stands on the first tick that gives it after costs", () => {
  const costs = { feeBps: 10, spreadBps: null, slippageBps: 3 };
  expect(singleTake({ side: "long", entry: 100, sl: 99, costs }, 1, "0.01")).toEqual([101.27, 101.27, 101.27]);
  expect(singleTake({ side: "long", entry: 100, sl: 99, costs }, 3, "0.01")[0]).toBe(103.53);
});
