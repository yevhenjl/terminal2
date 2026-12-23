import { expect, test } from "vitest";
import { atr5 } from "@/lib/reversal/leg";
import { BarrierSimulator } from "./barriers";
import { packMinutes } from "./history";
import { PlanMarket } from "./plan-market";
import { PLAN_VARIANTS, type PlanPrices, type PlanResult } from "./plan-trade";
import { aggregate, HOUR_MS, madeUpMinutes, MIN_MS } from "./testing/market";

const FROM = Date.parse("2026-11-10T00:00:00Z");
const LEAD = 3 * HOUR_MS;
const TO = FROM + 12 * HOUR_MS;
const BAR = 5 * MIN_MS;
const minutes = (seed: number) => madeUpMinutes(FROM - LEAD, 18 * 60, seed);
const COSTS = PLAN_VARIANTS.map(() => 0.0013);

/** The plan of a coin at 50 with an ATR₅ of 0.5: 1 ATR₅ to the stop, 1, 2 and 3 to the takes. */
const PLAN: PlanPrices & { atr: number } = { side: "long", entry: 50, sl: 49.5, tp: [50.5, 51, 51.5], limit: null, atr: 0.5 };

function visited(market: PlanMarket, symbol: string, t: number, plan = PLAN) {
  const out: { variant: number; result: PlanResult }[] = [];
  market.others(symbol, t, plan, COSTS, (variant, result) => out.push({ variant, result }));
  return out;
}

test("the same plan on another coin: from the same minute, at the same distances in its own ATR₅", () => {
  const market = new PlanMarket(FROM, TO);
  const other = minutes(5);
  market.add("AUSDT", packMinutes(minutes(4)));
  market.add("BUSDT", packMinutes(other));
  let compared = 0;
  // the whole position at TP1 is a trade between equal barriers, with 6 candles of time: the simulator of the Signals has it too
  const simulator = new BarrierSimulator(packMinutes(other), [{ kTp: 1, kSl: 1, horizonBars: 6, execution: "takerTaker", feeBps: 5, makerFeeBps: 2, slippageBps: 3 }]);
  for (let t = FROM; t < TO; t += 7 * BAR) {
    market.setMember("BUSDT", t);
    const [first] = visited(market, "AUSDT", t);
    const expected = simulator.trade("BUSDT", { event: "x", side: "long", signalTs: t, strength: null });
    if (typeof expected === "string") throw new Error(expected);
    expect(first.variant).toBe(0);
    expect(first.result.outcome).toBe(expected.outcome);
    expect(first.result.grossR - first.result.costR).toBeCloseTo(expected.r, 3);
    compared++;
  }
  expect(compared).toBeGreaterThan(15);
  // in the middle of a candle the ATR₅ is that of the closed ones
  market.setMember("BUSDT", FROM + 60 * BAR);
  const at = FROM + 60 * BAR + 3 * MIN_MS;
  const atr = atr5(aggregate(other.filter((m) => m.t < FROM + 60 * BAR), BAR))!;
  const entry = other.find((m) => m.t === at)!.o;
  const [{ result }] = visited(market, "AUSDT", at);
  expect(result.entry).toBeCloseTo(entry, 4);
  expect(result.costR).toBeCloseTo((0.0013 * entry) / atr, 4);
});

test("a coin is not its own baseline, nor is one outside the Universe, without ATR₅ or with a hole in its minutes", () => {
  const t = FROM + 24 * BAR;
  const market = new PlanMarket(FROM, TO);
  const add = (symbol: string, list: ReturnType<typeof minutes>, member = true) => {
    market.add(symbol, packMinutes(list));
    if (member) market.setMember(symbol, t);
  };
  add("AUSDT", minutes(4));
  add("OUT", minutes(5), false);
  add("NEW", minutes(6).filter((m) => m.t >= t - 5 * BAR));
  add("HOLE", minutes(7).filter((m) => m.t !== t + 119 * MIN_MS));
  expect(visited(market, "AUSDT", t)).toEqual([]);
  // the first minute after the longest plan may be missing
  add("NEAR", minutes(7).filter((m) => m.t !== t + 120 * MIN_MS));
  expect(visited(market, "AUSDT", t).map(({ variant }) => variant)).toEqual([0, 1]); // no limit order in this plan
  expect(visited(market, "NEAR", t).map(({ variant }) => variant)).toEqual([0, 1]);
});

test("the limit order stands at its distance too", () => {
  const market = new PlanMarket(FROM, TO);
  market.add("BUSDT", packMinutes(minutes(5)));
  let filled = 0;
  for (let t = FROM; t < TO; t += BAR) {
    market.setMember("BUSDT", t);
    const [market0, , limit] = visited(market, "AUSDT", t, { ...PLAN, limit: 49.9 });
    if (!limit) continue;
    filled++;
    // 0.2 ATR₅ better: 0.8 to the stop
    expect((market0.result.costR / limit.result.costR) * (limit.result.entry / market0.result.entry)).toBeCloseTo(0.8, 3);
  }
  expect(filled).toBeGreaterThan(10);
});
