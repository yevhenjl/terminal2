import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { exhaustionScore, REVERSAL_COMPONENTS } from "@/lib/reversal/exhaustion";
import type { StructureBreak } from "@/lib/reversal/tracker";
import type { ReversalComponents } from "@/lib/types";
import { BreakTable, scorer } from "./break-table";
import { seeded } from "./testing/market";

const MIN = 60_000;
const W = DEFAULTS.reversal.weights;
const NONE: ReversalComponents = { vwap: 0, ema: 0, climax: 0, flow: 0, oiFunding: 0, liq: 0, level: 0, candle: 0, btc: 0 };
const ALL = Object.fromEntries(REVERSAL_COMPONENTS.map((key) => [key, 1])) as unknown as ReversalComponents;

/** A break of a short; `id`: its Setup, `b`: its top. */
const found = (minute: number, components: Partial<ReversalComponents>, { id = "s1", b = 100, atr = 1, side = "short" as const } = {}) =>
  ({ id, ts: minute * MIN, side, b: { t: 0, price: b }, components, plan: { atr } }) as unknown as StructureBreak;

function tableOf(breaks: StructureBreak[], overMin = 5) {
  const table = new BreakTable();
  const add = table.coin("AUSDT");
  let traded = 0;
  for (const one of breaks) {
    add(one, () => {
      traded++;
      return { netR: 0, costR: 0, outcome: 1, overTs: one.ts + overMin * MIN };
    });
  }
  const minutes = (visit: (v: Parameters<BreakTable["tops"]>[2]) => void) => {
    const out: number[] = [];
    visit((coin, i) => out.push(coin.ts[i] / MIN));
    return out;
  };
  return {
    size: table.size, traded: () => traded,
    triggers: (weights = W, from = 0, to = 1000) => minutes((v) => table.triggers(scorer(weights), from * MIN, to * MIN, v)),
    tops: (from = 0, to = 1000) => minutes((v) => table.tops(from * MIN, to * MIN, v)),
  };
}

test("the score is that of the tracker, with components that are not known too", () => {
  const random = seeded(3);
  const table = new BreakTable();
  const add = table.coin("AUSDT");
  const all = Array.from({ length: 200 }, (_, i) => found(i, Object.fromEntries(REVERSAL_COMPONENTS.flatMap((key) => (random() < 0.2 ? [] : [[key, random()]]))), { id: `s${i}` }));
  for (const one of all) add(one, () => ({ netR: 0, costR: 0, outcome: 0, overTs: one.ts }));
  const weights = { ...W, vwap: 3, btc: 41 };
  let seen = 0;
  table.tops(0, Infinity, (coin, i) => {
    expect(scorer(weights)(coin, i)).toBeCloseTo(exhaustionScore(all[i].components, weights), 1);
    seen++;
  });
  expect(seen).toBe(200);
});

test("a later break at the same top is left out when no weights could prefer it", () => {
  const { size, traded } = tableOf([
    found(1, { ...NONE, vwap: 0.5 }), found(2, { ...NONE, vwap: 0.5 }), found(3, { ...NONE, vwap: 0.2 }), // nothing more in them
    found(4, { ...NONE, candle: 0.1 }), // more of the candle
    found(5, { ...NONE, vwap: 0.5, btc: undefined }), // one component fewer: the others weigh more
    found(6, { ...NONE, vwap: 0.5 }, { b: 101 }), // another top
  ]);
  expect(size).toBe(4);
  expect(traded()).toBe(4);
});

test("a Trigger is the first break at a top with E ≥ 60, and the next waits for the plan to be over", () => {
  const breaks = [
    found(1, NONE), found(2, ALL), found(3, ALL, { b: 101 }), // E = 0; the Trigger; its plan still runs
    found(8, ALL, { b: 101.2 }), // a new extreme that would have cancelled the plan (0.2 ATR₅ and more)
    found(20, ALL, { b: 101.3 }), // 0.1 is less than that: the same leg gets no other plan
    found(30, ALL, { id: "s2", b: 101.3 }), // another leg
  ];
  expect(tableOf(breaks).triggers()).toEqual([2, 8, 30]);
  // a period begins anew, its end is not in it
  expect(tableOf(breaks).triggers(W, 3, 30)).toEqual([3, 8]);
  expect(tableOf(breaks).tops()).toEqual([1, 3, 8, 20, 30]);
});

test("other weights make other Triggers", () => {
  const breaks = [found(1, { ...NONE, vwap: 1 }), found(20, { ...NONE, candle: 1 }, { id: "s2" })];
  const only = (key: keyof ReversalComponents) => ({ ...NONE, [key]: 100 });
  expect(tableOf(breaks).triggers()).toEqual([]);
  expect(tableOf(breaks).triggers(only("vwap"))).toEqual([1]);
  expect(tableOf(breaks).triggers(only("candle"))).toEqual([20]);
});
