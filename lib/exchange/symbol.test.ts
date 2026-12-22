import { expect, test } from "vitest";
import { SYMBOL_PATTERN } from "./symbol";

test.each(["BTCUSDT", "1000PEPEUSDT", "4USDT", "龙虾USDT", "币安人生USDT", "ラーメンUSDT"])("%s is a symbol", (symbol) => {
  expect(SYMBOL_PATTERN.test(symbol)).toBe(true);
});

test.each(["", "B", "btcusdt", "龙虾usdt", "BTC-USDT", "BTC USDT", "龙虾，USDT", "BTCUSDT&limit=1", "../USDT", "BTCUSDT\n", "\ud800USDT", "X".repeat(31)])(
  "%j is not", (symbol) => {
    expect(SYMBOL_PATTERN.test(symbol)).toBe(false);
  },
);
