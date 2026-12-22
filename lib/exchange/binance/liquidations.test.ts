import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseLiquidation } from "./liquidations";

// Written after Binance's documented payload, not recorded: Binance is unreachable from the cloud
const messages = JSON.parse(readFileSync("fixtures/binance/force-order-synthetic.json", "utf8")) as { o: object }[];

describe("parseLiquidation (`!forceOrder@arr`, PRD §2)", () => {
  test("a SELL order liquidates longs, a BUY order shorts; the sum is the filled quantity at the average price", () => {
    expect(parseLiquidation(messages[0])).toEqual({ symbol: "BTCUSDT", side: "long", usdt: 22_740, time: 1797505220000 });
    expect(parseLiquidation(messages[3])).toEqual({ symbol: "BTCUSDT", side: "short", usdt: 91_040, time: 1797505280000 });
    const partial = { ...messages[0], o: { ...messages[0].o, q: "2.000", z: "0.100", ap: "40000", p: "39000" } };
    expect(parseLiquidation(partial)?.usdt).toBe(4_000);
  });

  test("COIN-M contracts, unfilled orders, broken orders and the socket's other streams are not liquidations", () => {
    expect(parseLiquidation(messages[4])).toBeNull();
    expect(parseLiquidation({ ...messages[0], o: { ...messages[0].o, z: "0" } })).toBeNull();
    expect(parseLiquidation({ ...messages[0], o: { ...messages[0].o, ap: "abc" } })).toBeNull();
    expect(parseLiquidation([{ e: "24hrMiniTicker", s: "BTCUSDT" }])).toBeNull();
    expect(parseLiquidation({ e: "markPriceUpdate" })).toBeNull();
    expect(parseLiquidation(null)).toBeNull();
  });
});
