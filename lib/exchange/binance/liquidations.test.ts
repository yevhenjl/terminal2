import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseLiquidation, type Liquidation } from "./liquidations";

// Hand-written orders in the shape of the live ones, on the candles of the committed recording
const messages = JSON.parse(readFileSync("fixtures/binance/force-order-synthetic.json", "utf8")) as { o: object }[];
// Recorded from Binance on 2026-12-22: USDⓈ-M longs and shorts, and a COIN-M contract
const live = JSON.parse(readFileSync("fixtures/binance/force-order-live.json", "utf8")) as { o: object }[];

describe("parseLiquidation (`!forceOrder@arr`, PRD §2)", () => {
  test("a SELL order liquidates longs, a BUY order shorts; the sum is the filled quantity at the average price", () => {
    expect(parseLiquidation(messages[0])).toEqual({ symbol: "BTCUSDT", side: "long", usdt: 22_740, time: 1797505220000 });
    expect(parseLiquidation(messages[3])).toEqual({ symbol: "BTCUSDT", side: "short", usdt: 91_040, time: 1797505280000 });
    const partial = { ...messages[0], o: { ...messages[0].o, q: "2.000", z: "0.100", ap: "40000", p: "39000" } };
    expect((parseLiquidation(partial) as Liquidation).usdt).toBe(4_000);
  });

  test("messages recorded from Binance: USDⓈ-M orders are read, the COIN-M one is skipped", () => {
    expect(live.map(parseLiquidation)).toEqual([
      { symbol: "INITUSDT", side: "long", usdt: expect.closeTo(952.402, 3), time: 1797926452134 },
      { symbol: "BTCUSDT", side: "short", usdt: expect.closeTo(493.572, 3), time: 1797926649099 },
      null,
    ]);
  });

  test("COIN-M contracts, unfilled orders and the socket's other streams are not liquidations", () => {
    expect(parseLiquidation(messages[4])).toBeNull();
    expect(parseLiquidation({ ...messages[0], o: { ...messages[0].o, z: "0" } })).toBeNull();
    expect(parseLiquidation([{ e: "24hrMiniTicker", s: "BTCUSDT" }])).toBeNull();
    expect(parseLiquidation({ e: "markPriceUpdate" })).toBeNull();
    expect(parseLiquidation(null)).toBeNull();
  });

  test("a liquidation in an unknown shape is told apart from no liquidation", () => {
    expect(parseLiquidation({ ...messages[0], o: { ...messages[0].o, ap: "abc" } })).toBe("invalid");
    expect(parseLiquidation({ e: "forceOrder", E: 1 })).toBe("invalid");
  });
});
