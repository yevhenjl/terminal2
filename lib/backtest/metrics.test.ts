import { expect, test } from "vitest";
import type { Barriers } from "./barriers";
import { metricsByEvent } from "./metrics";
import { byEntry } from "./order";
import type { RunTrade } from "./session";

const PARAMS: Barriers = { kTp: 1, kSl: 1, horizonBars: 12, execution: "takerTaker", feeBps: 5, makerFeeBps: 2, slippageBps: 0 };
const MIN = 60_000;
const trade = (r: number, outcome: 1 | 0 | -1, entryMin: number, exitMin: number, event = "impulse5m"): RunTrade => ({
  symbol: "AUSDT", event, side: "long", signalTs: 0, entryTs: entryMin * MIN, entry: 100, exitTs: exitMin * MIN, exit: 100, atr: 1, outcome, r, strength: null,
});

test("metrics of PRD §12.4 by hand", () => {
  // closing order: +0.9, −1.1, −1.1, +0.3, +0.9; the curve 0.9, −0.2, −1.3, −1.0, −0.1
  const trades = [trade(0.9, 1, 0, 10), trade(-1.1, -1, 5, 20), trade(0.9, 1, 6, 90), trade(-1.1, -1, 10, 30), trade(0.3, 0, 12, 72)];
  const { impulse5m: m } = metricsByEvent(trades, PARAMS);
  expect(m.n).toBe(5);
  expect(m.hitRate).toBeCloseTo(0.4);
  expect(m.breakEvenHitRate).toBeCloseTo(0.55); // ½ + 0.1 / (2 · 1)
  expect(m.avgR).toBeCloseTo(-0.02);
  expect(m.costR).toBeCloseTo(0.1); // 0.10% of 100, with a risk of 1
  expect(m.expectancy).toBeCloseTo(0.6 * 0.7 - 0.4 * 1.1); // p·avgWin − (1 − p)·avgLoss
  expect(m.profitFactor).toBeCloseTo(2.1 / 2.2);
  expect(m.maxDdR).toBeCloseTo(2.2);
  expect(m.avgMinutes).toBeCloseTo((10 + 15 + 84 + 20 + 60) / 5);
});

test("each event type on its own; the drawdown of a curve that only falls counts from zero; no losses, no profit factor", () => {
  const m = metricsByEvent([trade(-1, -1, 0, 5, "b"), trade(-1, -1, 0, 6, "b"), trade(1, 1, 0, 5, "a")], PARAMS);
  expect(Object.keys(m)).toEqual(["a", "b"]);
  expect(m.b.maxDdR).toBe(2);
  expect(m.a).toMatchObject({ n: 1, profitFactor: null, maxDdR: 0 });
});

test("the order of trades does not depend on the order of the symbols", () => {
  const a = { ...trade(1, 1, 0, 5), symbol: "AUSDT" };
  const b = { ...trade(1, 1, 0, 5), symbol: "BUSDT" };
  expect([b, a].sort(byEntry)).toEqual([a, b].sort(byEntry));
});
