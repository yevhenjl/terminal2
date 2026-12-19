import { expect, test } from "vitest";
import fixture from "@/fixtures/binance/exchangeInfo-trimmed.json";
import { parseExchangeInfo } from "./symbols";

test("keeps USDT-margined TRADING perpetuals with their tickSize", () => {
  expect(parseExchangeInfo(fixture)).toEqual([
    { symbol: "BTCUSDT", tickSize: "0.10", pricePrecision: 2 },
    { symbol: "ETHUSDT", tickSize: "0.01", pricePrecision: 2 },
    { symbol: "1000PEPEUSDT", tickSize: "0.0000001", pricePrecision: 7 },
  ]);
});

test("drops TradFi perpetuals and non-USDT quotes", () => {
  const symbols = parseExchangeInfo(fixture).map((s) => s.symbol);
  expect(symbols).not.toContain("XAUUSDT");
  expect(symbols).not.toContain("ETHBTC");
});

test("rejects a malformed exchangeInfo", () => {
  expect(() => parseExchangeInfo({ symbols: [{ symbol: "X" }] })).toThrow();
});
