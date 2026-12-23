import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { isConfirmed } from "@/lib/reversal/history";
import type { BacktestParams, PlanHistory } from "@/lib/types";
import { backtestRequest } from "./params";
import { planHistories } from "./plan-history";

const W = DEFAULTS.reversal.weights;
const NOW = { reversalWeights: null, takerFeeBps: 5, impulseMode: "move" as const };
const of = (n: number, expectancyR = -0.1): PlanHistory => ({ n, tp1Share: 0.7, expectancyR, seR: 0.02 });
const run = (long: PlanHistory | null, short: PlanHistory | null, over: Partial<BacktestParams> = {}) =>
  ({ params: { ...backtestRequest.parse({ symbols: ["AUSDT"], from: 1e12, to: 1.001e12, events: ["reversal"] }), ...over }, history: { long, short } });

test("the latest run that measured the plan with the settings of now, for either side", () => {
  expect(planHistories([], NOW)).toEqual({ long: null, short: null });
  expect(planHistories([run(of(300), null), run(of(400), of(500))], NOW)).toEqual({ long: of(300), short: of(500) });
  const others: Partial<BacktestParams>[] = [
    { feeBps: 4 }, { slippageBps: 0 }, { slippageBps: 50 }, { impulseMode: "volatility" }, { reversalWeights: { ...W, candle: W.candle + 5 } },
  ];
  expect(planHistories([...others.map((over) => run(of(900), of(900), over)), run(of(300), of(300))], NOW)).toEqual({ long: of(300), short: of(300) });
  // a run's history is that of the entry at the market, whatever entry its own trades have
  expect(planHistories([run(of(300), of(300), { execution: "makerEntry" })], NOW).long).toEqual(of(300));
});

test("with applied weights of E only the runs made with them count", () => {
  const weights = { ...W, candle: 50 };
  const applied = { ...NOW, reversalWeights: { runId: "r", weights, trainedFrom: 1.1e12, trainedTo: 1.2e12 } };
  const runs = [run(of(300), of(300)), run(of(400), of(400), { reversalWeights: weights })];
  expect(planHistories(runs, applied).long).toEqual(of(400));
  expect(planHistories(runs, NOW).long).toEqual(of(300));
  // nor may a run praise the weights over the very days they were fitted to
  const over = (from: number, to: number) => planHistories([run(of(400), of(400), { reversalWeights: weights, from, to })], applied).long;
  expect([over(1.19e12, 1.3e12), over(1e12, 1.11e12), over(1e12, 1.3e12)]).toEqual([null, null, null]);
  expect([over(1e12, 1.1e12), over(1.2e12, 1.3e12)]).toEqual([of(400), of(400)]);
});

test("a look at one coin does not take the place of a large run, but is better than nothing", () => {
  expect(planHistories([run(of(12), of(250)), run(of(9), of(9)), run(of(400), of(400))], NOW)).toEqual({ long: of(400), short: of(250) });
  expect(planHistories([run(of(12), null), run(of(9), of(9))], NOW)).toEqual({ long: of(12), short: of(9) });
});

test("confirmed: 200 trades, and a profit beyond its error", () => {
  expect(isConfirmed(null)).toBe(false);
  expect(isConfirmed(of(1000, 0.05))).toBe(true);
  expect(isConfirmed(of(1000, 0.04))).toBe(false); // two errors are 0.04
  expect(isConfirmed(of(199, 0.5))).toBe(false);
  expect(isConfirmed({ ...of(1000, 0.5), seR: null })).toBe(false); // too few days to tell
});
