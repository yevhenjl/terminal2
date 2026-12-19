import { describe, expect, test } from "vitest";
import { fixKeyboardLayout, searchSymbols, tickerOf } from "./search";

describe("tickerOf", () => {
  test("drops the USDT suffix", () => {
    expect(tickerOf("BTCUSDT")).toBe("BTC");
    expect(tickerOf("1000PEPEUSDT")).toBe("1000PEPE");
  });
});

describe("keyboard layout fix (PRD §9)", () => {
  test("«иес» typed on the Russian layout is btc", () => {
    expect(fixKeyboardLayout("иес")).toBe("btc");
  });

  test("the Ukrainian layout works too (і is on the S key)", () => {
    expect(fixKeyboardLayout("іщд")).toBe("sol");
  });

  test("keeps Latin letters and digits, ignores case", () => {
    expect(fixKeyboardLayout("ИЕС")).toBe("btc");
    expect(fixKeyboardLayout("1000рузу")).toBe("1000hepe");
    expect(fixKeyboardLayout("sol")).toBe("sol");
  });
});

const symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "1000PEPEUSDT", "WSOLUSDT", "SOLVUSDT", "BTCDOMUSDT", "PEPEUSDT"];

describe("searchSymbols", () => {
  test("an empty query keeps everything in the given order", () => {
    expect(searchSymbols(symbols, "")).toEqual(symbols);
    expect(searchSymbols(symbols, "  ")).toEqual(symbols);
  });

  test("matches a substring of the ticker without case", () => {
    expect(searchSymbols(symbols, "tc")).toEqual(["BTCUSDT", "BTCDOMUSDT"]);
  });

  test("prefix matches come before inner matches, each keeping the given order", () => {
    expect(searchSymbols(symbols, "sol")).toEqual(["SOLUSDT", "SOLVUSDT", "WSOLUSDT"]);
  });

  test("a multiplier prefix such as 1000 does not hide the name: «pepe» finds 1000PEPE as a prefix", () => {
    expect(searchSymbols(symbols, "pepe")).toEqual(["PEPEUSDT", "1000PEPEUSDT"]);
  });

  test("«иес» finds BTC", () => {
    expect(searchSymbols(symbols, "иес")).toEqual(["BTCUSDT", "BTCDOMUSDT"]);
  });

  test("the query is matched against the ticker, not the USDT suffix", () => {
    expect(searchSymbols(symbols, "usdt")).toEqual([]);
  });

  test("answers in well under 50 ms on 600 symbols (PRD §9)", () => {
    const many = Array.from({ length: 600 }, (_, i) => `${i.toString(36).toUpperCase()}COIN${i}USDT`);
    const t0 = performance.now();
    searchSymbols(many, "coin1");
    searchSymbols(many, "иес");
    expect(performance.now() - t0).toBeLessThan(50);
  });
});
