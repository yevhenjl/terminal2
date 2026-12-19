import { describe, expect, test } from "vitest";
import { aggTradeStreamName, markPriceStreamName, parseMarketEvent, tickerStreamName } from "./market-stream";

// Payloads as Binance USDⓈ-M sends them on the /market route
const aggTrade = { e: "aggTrade", E: 1797494648100, a: 5933014, s: "BTCUSDT", p: "45010.20", q: "0.250", f: 1, l: 1, T: 1797494648099, m: true };
const markPrice = { e: "markPriceUpdate", E: 1797494648000, s: "BTCUSDT", p: "45008.00000000", i: "45019.10", P: "45232.40", r: "0.00006772", T: 1797523200000 };
const ticker = { e: "24hrTicker", E: 1797494648000, s: "BTCUSDT", p: "-120.5", P: "-0.267", w: "45100", c: "45010.20", Q: "0.1", o: "45130.7", h: "45300", l: "44900", v: "1", q: "2" };

describe("stream names", () => {
  test("lower-case symbol, route-specific suffix (PRD §2)", () => {
    expect(aggTradeStreamName("BTCUSDT")).toBe("btcusdt@aggTrade");
    expect(markPriceStreamName("BTCUSDT")).toBe("btcusdt@markPrice@1s");
    expect(tickerStreamName("BTCUSDT")).toBe("btcusdt@ticker");
  });
});

describe("parseMarketEvent", () => {
  test("aggTrade: price and time of the trade", () => {
    expect(parseMarketEvent(aggTrade)).toEqual({
      kind: "aggTrade", symbol: "BTCUSDT", price: 45010.2, time: 1797494648099, eventTime: 1797494648100,
      trade: { firstId: 1, lastId: 1, qty: 0.25, sellerAggressor: true },
    });
  });

  test("aggTrade without size, trade ids or side still gives the price, without a trade for the delta", () => {
    const event = parseMarketEvent({ ...aggTrade, q: undefined, m: undefined });
    expect(event).toMatchObject({ kind: "aggTrade", price: 45010.2 });
    expect(event).not.toHaveProperty("trade");
    expect(parseMarketEvent({ ...aggTrade, E: undefined })).toMatchObject({ time: 1797494648099, eventTime: 1797494648099 });
  });

  test("markPriceUpdate: mark, funding rate and next funding time", () => {
    expect(parseMarketEvent(markPrice)).toEqual({
      kind: "markPrice", symbol: "BTCUSDT", markPrice: 45008, fundingRate: 0.00006772, nextFundingTime: 1797523200000,
    });
  });

  test("24hrTicker: 24h change in percent", () => {
    expect(parseMarketEvent(ticker)).toEqual({ kind: "ticker", symbol: "BTCUSDT", changePct24h: -0.267 });
  });

  test("a combined-stream wrapper is unwrapped", () => {
    expect(parseMarketEvent({ stream: "btcusdt@aggTrade", data: aggTrade })).toMatchObject({ kind: "aggTrade" });
  });

  test("replies, kline events and malformed payloads are not market events", () => {
    expect(parseMarketEvent({ result: null, id: 1 })).toBeNull();
    expect(parseMarketEvent({ e: "kline", s: "BTCUSDT" })).toBeNull();
    expect(parseMarketEvent({ ...aggTrade, p: "not a number" })).toBeNull();
    expect(parseMarketEvent({ ...markPrice, r: undefined })).toBeNull();
    expect(parseMarketEvent(null)).toBeNull();
  });
});
