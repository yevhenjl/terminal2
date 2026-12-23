import { expect, test } from "vitest";
import { backtestRequest } from "./params";

const FROM = Date.parse("2026-11-10T00:00:00Z");
const DAY = 86_400_000;
const base = { symbols: ["ETHUSDT", "BTCUSDT", "ETHUSDT"], from: FROM + 61_000, to: FROM + DAY + 299_999 };

test("defaults of PRD App. B, whole 5m candles, one order of symbols", () => {
  expect(backtestRequest.parse(base)).toEqual({
    symbols: ["BTCUSDT", "ETHUSDT"], from: FROM, to: FROM + DAY, events: ["breakout15m", "impulse5m"],
    kTp: 1, kSl: 1, horizonBars: 12, feeBps: 5, slippageBps: 3, impulseMode: "move", execution: "takerTaker", baseline: false,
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
  ["what a later ticket brings", { events: ["reversal"] }],
  ["the maker entry", { execution: "makerEntry" }],
  ["an unknown key", { ktp: 2 }],
])("refused: %s", (_, over) => expect(backtestRequest.safeParse({ ...base, ...over }).success).toBe(false));
