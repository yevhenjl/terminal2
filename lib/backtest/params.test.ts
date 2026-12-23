import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { defaultSrThresholds } from "@/lib/settings/schema";
import { backtestRequest, costOf, finishedPeriod } from "./params";

const FROM = Date.parse("2026-11-10T00:00:00Z");
const DAY = 86_400_000;
const base = { symbols: ["ETHUSDT", "BTCUSDT", "ETHUSDT"], from: FROM + 61_000, to: FROM + DAY + 299_999 };

test("defaults of PRD App. B, whole 5m candles, one order of symbols", () => {
  expect(backtestRequest.parse(base)).toEqual({
    symbols: ["BTCUSDT", "ETHUSDT"], from: FROM, to: FROM + DAY, events: ["breakout15m", "impulse5m"],
    kTp: 1, kSl: 1, horizonBars: 12, feeBps: 5, slippageBps: 3, impulseMode: "move", execution: "takerTaker", baseline: true,
    reversalWeights: DEFAULTS.reversal.weights, makerFeeBps: 2, topN: 5, calibrate: false, rating: { weights: DEFAULTS.rating.weights, thresholds: defaultSrThresholds(), directionMode: DEFAULTS.rating.directionMode },
  });
  expect(backtestRequest.parse({ ...base, symbols: "top50" }).symbols).toBe("top50");
});

test.each([
  ["no symbols", { symbols: [] }],
  ["a path as a symbol", { symbols: ["../../etc"] }],
  ["an empty period", { to: base.from + 1000 }],
  ["years", { to: FROM + 401 * DAY }],
  ["a barrier of nothing", { kTp: 0 }],
  ["half a candle", { horizonBars: 1.5 }],
  ["an event there is none of", { events: ["reversals"] }],
  ["weights of E that are all 0", { reversalWeights: Object.fromEntries(Object.keys(DEFAULTS.reversal.weights).map((key) => [key, 0])) }],
  ["weights to fit without what they are fitted to", { calibrate: true }],
  ["an execution there is none of", { execution: "makerMaker" }],
  ["half of the market as a top", { topN: 11 }],
  ["a rating with weights only", { rating: { weights: DEFAULTS.rating.weights } }],
  ["an unknown key", { ktp: 2 }],
])("refused: %s", (_, over) => expect(backtestRequest.safeParse({ ...base, ...over }).success).toBe(false));

test("a run of Reversal Setups is limited by the memory of its baseline", () => {
  const symbols = Array.from({ length: 100 }, (_, i) => `C${i}USDT`);
  const ok = (over: object) => backtestRequest.safeParse({ symbols, from: FROM, to: FROM + 201 * DAY, events: ["reversal"], ...over }).success;
  expect([ok({}), ok({ to: FROM + 200 * DAY }), ok({ baseline: false }), ok({ events: ["hint"] })]).toEqual([false, true, true, true]);
  expect([ok({ symbols: "top50", to: FROM + 400 * DAY }), ok({ symbols: "top50" })]).toEqual([true, true]);
});

test("every event and both executions; the events in one order", () => {
  expect(backtestRequest.parse({ ...base, events: ["reversal", "ratingTop", "hint", "impulse5m", "hint"], execution: "makerEntry" }))
    .toMatchObject({ events: ["hint", "impulse5m", "ratingTop", "reversal"], execution: "makerEntry" });
});

test("costs of PRD §12.3: 0.13% for taker and taker, 0.10% with the maker entry", () => {
  const params = backtestRequest.parse(base);
  expect(costOf(params)).toBeCloseTo(0.0013, 12);
  expect(costOf({ ...params, execution: "makerEntry" })).toBeCloseTo(0.001, 12);
});

test("the period ends where the longest trade of the grid can be over, or that of the run when it is longer", () => {
  const params = backtestRequest.parse(base);
  const now = params.to + 60_000;
  expect(finishedPeriod(params, now)!.to).toBe(params.to - 24 * 300_000);
  expect(finishedPeriod({ ...params, horizonBars: 48 }, now)!.to).toBe(params.to - 48 * 300_000);
});
