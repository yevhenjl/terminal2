import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { SeriesCache } from "./series-cache";

const candles = (n: number): Candle[] =>
  Array.from({ length: n }, (_, i) => ({ t: i * 300_000, o: 1, h: 2, l: 0.5, c: 1.5, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true }));

test("a series is served back for the same symbol and timeframe within 60 s", () => {
  let now = 1_000;
  const cache = new SeriesCache({ now: () => now });
  const series = candles(3);
  cache.put("BTCUSDT", "15m", series);
  now += 59_999;
  expect(cache.get("BTCUSDT", "15m")).toEqual(series);
});

test("it expires after 60 s (PRD §5)", () => {
  let now = 1_000;
  const cache = new SeriesCache({ now: () => now });
  cache.put("BTCUSDT", "15m", candles(3));
  now += 60_001;
  expect(cache.get("BTCUSDT", "15m")).toBeNull();
});

test("entries are kept apart per symbol and timeframe", () => {
  const cache = new SeriesCache({ now: () => 0 });
  cache.put("BTCUSDT", "5m", candles(2));
  expect(cache.get("BTCUSDT", "15m")).toBeNull();
  expect(cache.get("ETHUSDT", "5m")).toBeNull();
});

test("putting again replaces the entry and restarts its 60 s", () => {
  let now = 0;
  const cache = new SeriesCache({ now: () => now });
  cache.put("BTCUSDT", "5m", candles(2));
  now = 50_000;
  cache.put("BTCUSDT", "5m", candles(4));
  now = 100_000;
  expect(cache.get("BTCUSDT", "5m")).toHaveLength(4);
});

test("an empty series is not cached", () => {
  const cache = new SeriesCache({ now: () => 0 });
  cache.put("BTCUSDT", "5m", []);
  expect(cache.get("BTCUSDT", "5m")).toBeNull();
});

test("expired entries are dropped when new ones arrive, so the cache stays small", () => {
  let now = 0;
  const cache = new SeriesCache({ now: () => now });
  cache.put("A", "5m", candles(1));
  now = 70_000;
  cache.put("B", "5m", candles(1));
  expect(cache.size()).toBe(1);
});
