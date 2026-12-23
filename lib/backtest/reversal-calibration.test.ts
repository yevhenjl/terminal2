import { expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { REVERSAL_COMPONENTS } from "@/lib/reversal/exhaustion";
import type { StructureBreak } from "@/lib/reversal/tracker";
import type { ReversalComponents } from "@/lib/types";
import { BreakTable } from "./break-table";
import { calibrateReversal } from "./reversal-calibration";
import { seeded } from "./testing/market";

// 6 days of training and 2 of test in place of 30 and 7: the same way, with less made-up history
vi.mock("@/config/defaults", async (original) => {
  const { DEFAULTS: real } = await original<typeof import("@/config/defaults")>();
  return { DEFAULTS: { ...real, backtest: { ...real.backtest, walkForward: { trainDays: 6, testDays: 2 } } } };
});

const MIN = 60_000;
const DAY = 1440 * MIN;
const FROM = Date.parse("2026-11-10T00:00:00Z");
const W = DEFAULTS.reversal.weights;
type Known = Omit<ReversalComponents, "liq">;

/** Breaks every 10 minutes on 6 coins, each at a top of its own, components at random; `chance`: the odds of a take of 1R. */
function madeUp(days: number, chance: (c: Known) => number, { costR = 0.05, coins = 6, onProgress }: { costR?: number; coins?: number; onProgress?: (part: number) => void } = {}) {
  const random = seeded(11);
  const breaks = new BreakTable();
  for (let coin = 0; coin < coins; coin++) {
    const add = breaks.coin(`C${coin}`);
    for (let ts = FROM, i = 0; ts < FROM + days * DAY; ts += 10 * MIN, i++) {
      const components = Object.fromEntries(REVERSAL_COMPONENTS.filter((key) => key !== "liq").map((key) => [key, random()])) as unknown as Known;
      const outcome = random() < chance(components) ? 1 : -1;
      add({ id: `s${i}`, ts, side: "short", b: { t: ts, price: 100 }, components, plan: { atr: 1 } } as unknown as StructureBreak,
        () => ({ netR: outcome - costR, costR, outcome, overTs: ts + 5 * MIN }));
    }
  }
  return calibrateReversal({ breaks, params: { from: FROM, to: FROM + days * DAY, reversalWeights: W }, onProgress });
}

test("a component that tells takes from stops gets the weight and holds out of sample", () => {
  const parts: number[] = [];
  const c = madeUp(14, ({ candle }) => 0.15 + 0.7 * candle, { onProgress: (part) => parts.push(part) })!;
  expect(parts.at(-1)).toBeCloseTo(1);
  expect(parts).toEqual([...parts].sort((a, b) => a - b));
  expect(c.windows.map((w) => [(w.from - FROM) / DAY, (w.to - FROM) / DAY])).toEqual([[6, 8], [8, 10], [10, 12], [12, 14]]);
  expect(Object.values(c.weights).reduce((a, b) => a + b, 0)).toBe(100);
  expect(c.weights.candle).toBeGreaterThanOrEqual(40);
  for (const key of REVERSAL_COMPONENTS) if (key !== "candle") expect(c.weights[key]).toBeLessThan(c.weights.candle / 2);
  // history has no liquidations: their weight is not a matter of the search
  expect(c.weights.liq).toBe(W.liq);
  expect(c.windows.every((w) => w.weights.liq === W.liq)).toBe(true);
  expect(c.currentWeights).toEqual(W);
  expect(c.fitted.avgR).toBeGreaterThan(c.current.avgR + 0.1);
  expect(c.fitted.avgR).toBeGreaterThan(c.any.avgR + 0.2);
  expect(c.fitted.grossR - c.fitted.avgR).toBeCloseTo(0.05, 6);
  expect(c.gainR).toBeCloseTo(c.fitted.avgR - c.current.avgR, 9);
  expect(c.verdict).toEqual({ monotonic: true, positive: true, better: true, overfit: false });
  expect(c.passed).toBe(true);
  for (const deciles of [c.deciles, c.inSampleDeciles]) expect(deciles.at(-1)!.expectancyR).toBeGreaterThan(deciles[0].expectancyR + 0.5);
  // the breaks of the test weeks, each once
  expect(c.deciles.reduce((sum, d) => sum + d.n, 0)).toBe((8 * 144 * 6));
});

test("noise is fitted in the training and gives nothing after it: refused", () => {
  const c = madeUp(14, () => 0.5)!;
  expect(c.inSample.avgR).toBeGreaterThan(c.fitted.avgR);
  expect(Math.abs(c.fitted.grossR)).toBeLessThan(0.1);
  expect(c.verdict).toMatchObject({ positive: false, better: false });
  expect(c.passed).toBe(false);
});

test("nothing is proposed from fewer than 200 Triggers", () => {
  expect(madeUp(14, () => 0.5, { coins: 1 })).toBeNull();
});
