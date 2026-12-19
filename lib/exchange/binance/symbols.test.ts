import { describe, expect, test } from "vitest";
import fixture from "@/fixtures/binance/exchangeInfo-trimmed.json";
import real from "@/fixtures/binance/exchangeInfo-universe.json";
import { parseExchangeInfo } from "./symbols";

test("keeps USDT-margined TRADING perpetuals with their tickSize", () => {
  expect(parseExchangeInfo(fixture)).toEqual([
    { symbol: "BTCUSDT", baseAsset: "BTC", tickSize: "0.10", pricePrecision: 2 },
    { symbol: "ETHUSDT", baseAsset: "ETH", tickSize: "0.01", pricePrecision: 2 },
    { symbol: "1000PEPEUSDT", baseAsset: "1000PEPE", tickSize: "0.0000001", pricePrecision: 7 },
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

// A trimmed slice of the real exchangeInfo (recorded 2026-12-17): every kind of row the list must reject
describe("list of symbols on a real exchangeInfo (PRD §9)", () => {
  const symbols = parseExchangeInfo(real).map((s) => s.symbol);

  test("keeps TRADING USDT-M crypto perpetuals, index perpetuals included", () => {
    expect(symbols).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT", "BTCDOMUSDT", "1000PEPEUSDT", "USTCUSDT"]);
  });

  test("drops TradFi perpetuals (equities, metals)", () => {
    expect(symbols).not.toContain("TSLAUSDT");
    expect(symbols).not.toContain("XAUUSDT");
  });

  test("drops stablecoin base assets but keeps lookalikes such as USTC", () => {
    expect(symbols).not.toContain("USDCUSDT");
    expect(symbols).toContain("USTCUSDT");
  });

  test("drops quarterlies, other quote assets and contracts that are not TRADING", () => {
    expect(symbols).not.toContain("BTCUSDT_261225");
    expect(symbols).not.toContain("BTCUSDC");
    expect(symbols).not.toContain("OMGUSDT");
    expect(symbols).not.toContain("GAIBUSDT");
  });
});

test("keeps the listing time (onboardDate) for the Universe's ≥ 3 days rule (PRD §10.1)", () => {
  const btc = parseExchangeInfo(real).find((s) => s.symbol === "BTCUSDT");
  expect(btc?.onboardDate).toBeGreaterThan(1_500_000_000_000);
});
