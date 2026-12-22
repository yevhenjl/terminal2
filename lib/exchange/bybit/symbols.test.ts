import { expect, test } from "vitest";
import { mapToBybit, parseInstrumentsPage, splitMultiplier } from "./symbols";

const binance = (...pairs: [string, string][]) => pairs.map(([symbol, baseAsset]) => ({ symbol, baseAsset }));
const bybit = (...pairs: [string, string][]) => pairs.map(([symbol, baseCoin]) => ({ symbol, baseCoin }));

test("prefixes and suffixes of powers of ten from 1000 become a quantity multiplier", () => {
  expect(splitMultiplier("1000PEPE")).toEqual({ coin: "PEPE", multiplier: 1000 });
  expect(splitMultiplier("1000000MOG")).toEqual({ coin: "MOG", multiplier: 1_000_000 });
  expect(splitMultiplier("10000LADYS")).toEqual({ coin: "LADYS", multiplier: 10_000 });
  expect(splitMultiplier("SHIB1000")).toEqual({ coin: "SHIB", multiplier: 1000 });
  expect(splitMultiplier("1000龙虾")).toEqual({ coin: "龙虾", multiplier: 1000 });
  expect(splitMultiplier("龙虾1000")).toEqual({ coin: "龙虾", multiplier: 1000 });
  // not a multiplier: 1INCH, 100 is below 1000, a number inside a name
  expect(splitMultiplier("1INCH")).toEqual({ coin: "1INCH", multiplier: 1 });
  expect(splitMultiplier("100X")).toEqual({ coin: "100X", multiplier: 1 });
  expect(splitMultiplier("BTC")).toEqual({ coin: "BTC", multiplier: 1 });
});

test("same coin, USDT, perpetual: plain symbols map 1:1", () => {
  const m = mapToBybit(binance(["BTCUSDT", "BTC"], ["ETHUSDT", "ETH"]), bybit(["BTCUSDT", "BTC"], ["ETHUSDT", "ETH"]));
  expect(m.get("BTCUSDT")).toEqual({ bybitSymbol: "BTCUSDT", qtyMultiplier: 1 });
  expect(m.get("ETHUSDT")).toEqual({ bybitSymbol: "ETHUSDT", qtyMultiplier: 1 });
});

test("1000PEPE-style prefixes: equal prefixes are 1:1, different ones convert the quantity", () => {
  const m = mapToBybit(
    binance(["1000PEPEUSDT", "1000PEPE"], ["1000SHIBUSDT", "1000SHIB"], ["BONKUSDT", "BONK"], ["1000000MOGUSDT", "1000000MOG"]),
    bybit(["1000PEPEUSDT", "1000PEPE"], ["SHIB1000USDT", "SHIB1000"], ["1000BONKUSDT", "1000BONK"], ["MOGUSDT", "MOG"]),
  );
  expect(m.get("1000PEPEUSDT")).toEqual({ bybitSymbol: "1000PEPEUSDT", qtyMultiplier: 1 });
  expect(m.get("1000SHIBUSDT")).toEqual({ bybitSymbol: "SHIB1000USDT", qtyMultiplier: 1 });
  // one Bybit lot is 1000 BONK = 1000 Binance BONK
  expect(m.get("BONKUSDT")).toEqual({ bybitSymbol: "1000BONKUSDT", qtyMultiplier: 1000 });
  // one Bybit MOG is a millionth of a Binance 1000000MOG lot
  expect(m.get("1000000MOGUSDT")).toEqual({ bybitSymbol: "MOGUSDT", qtyMultiplier: 1e-6 });
});

test("ambiguous matches count as absent on Bybit; so do coins Bybit does not list", () => {
  const m = mapToBybit(
    binance(["PEPEUSDT", "PEPE"], ["FLOKIUSDT", "FLOKI"], ["1000FLOKIUSDT", "1000FLOKI"], ["XYZUSDT", "XYZ"], ["SOLUSDT", "SOL"]),
    bybit(["PEPEUSDT", "PEPE"], ["1000PEPEUSDT", "1000PEPE"], ["FLOKIUSDT", "FLOKI"], ["SOLUSDT", "SOL"]),
  );
  expect(m.has("PEPEUSDT")).toBe(false); // two Bybit contracts for PEPE
  expect(m.has("FLOKIUSDT")).toBe(false); // two Binance contracts for FLOKI
  expect(m.has("1000FLOKIUSDT")).toBe(false);
  expect(m.has("XYZUSDT")).toBe(false); // not on Bybit
  expect(m.get("SOLUSDT")?.bybitSymbol).toBe("SOLUSDT");
});

test("instruments-info keeps only TRADING USDT perpetuals and hands back the cursor", () => {
  const page = parseInstrumentsPage({
    category: "linear",
    list: [
      { symbol: "BTCUSDT", contractType: "LinearPerpetual", status: "Trading", baseCoin: "BTC", quoteCoin: "USDT", priceScale: "2" },
      { symbol: "BTCPERP", contractType: "LinearPerpetual", status: "Trading", baseCoin: "BTC", quoteCoin: "USDC" },
      { symbol: "BTCUSDT-26DEC25", contractType: "LinearFutures", status: "Trading", baseCoin: "BTC", quoteCoin: "USDT" },
      { symbol: "NEWUSDT", contractType: "LinearPerpetual", status: "PreLaunch", baseCoin: "NEW", quoteCoin: "USDT" },
    ],
    nextPageCursor: "abc",
  });
  expect(page).toEqual({ instruments: [{ symbol: "BTCUSDT", baseCoin: "BTC" }], nextPageCursor: "abc" });
});
