import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { priceLineState } from "./price-line";

const OPEN = 1_797_492_300_000;
const candle: Candle = { t: OPEN, o: 100, h: 105, l: 99, c: 101, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: false };

test("the line sits at the last trade price, not at the kline close", () => {
  expect(priceLineState({ price: 103.5, candle, tf: "5m", now: OPEN + 60_000 })?.price).toBe(103.5);
});

test("without a trade yet the kline close is used", () => {
  expect(priceLineState({ price: null, candle, tf: "5m", now: OPEN + 60_000 })?.price).toBe(101);
});

test("the title is the mm:ss countdown to the close of the forming candle", () => {
  expect(priceLineState({ price: 101, candle, tf: "5m", now: OPEN + 28_000 })?.title).toBe("04:32");
  expect(priceLineState({ price: 101, candle, tf: "1h", now: OPEN + 28_000 })?.title).toBe("59:32");
});

test("green while price is at or above the candle open, red below it", () => {
  const up = priceLineState({ price: 100, candle, tf: "5m", now: OPEN })?.color;
  const down = priceLineState({ price: 99.9, candle, tf: "5m", now: OPEN })?.color;
  expect(up).toBe("#26a69a");
  expect(down).toBe("#ef5350");
});

test("no candle, no line", () => {
  expect(priceLineState({ price: 100, candle: null, tf: "5m", now: OPEN })).toBeNull();
});
