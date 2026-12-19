import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { CandleSeries } from "./candle-series";

const T = 900_000;
const k = (i: number, closed = true, c = 100 + i): Candle => ({ t: i * T, o: c, h: c, l: c, c, v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed });

test("history seeds closed candles and the forming one; live candles that came first win", () => {
  const s = new CandleSeries(T, 3);
  s.apply(k(5, false, 999)); // early live update of the forming candle
  expect(s.isSeeded()).toBe(false);
  s.seed([k(1), k(2), k(3), k(4), k(5, false)]);
  expect(s.closed().map((c) => c.t / T)).toEqual([2, 3, 4]); // keeps the newest 3
  expect(s.forming()?.c).toBe(999);
  expect(s.warm(3)).toBe(true);
  expect(s.warm(4)).toBe(false);
});

test("a close appends, replaces the forming candle and bumps the version", () => {
  const s = new CandleSeries(T, 3);
  s.seed([k(1), k(2), k(3, false)]);
  const v = s.version;
  expect(s.apply(k(3, false, 50))).toBe(true);
  expect(s.version).toBe(v); // a forming update does not change the closed list
  expect(s.apply(k(3))).toBe(true);
  expect(s.closed().map((c) => c.t / T)).toEqual([1, 2, 3]);
  expect(s.forming()).toBeNull();
  expect(s.version).toBe(v + 1);
  expect(s.apply(k(2))).toBe(true); // a late repeat of an older candle is ignored
  expect(s.closed()).toHaveLength(3);
});

test("a missed candle makes the series cold, so the warm-up loads it again", () => {
  const s = new CandleSeries(T, 10);
  s.seed([k(1), k(2), k(3, false)]);
  expect(s.apply(k(4))).toBe(false); // candle 3 never closed here
  expect(s.isSeeded()).toBe(false);
  expect(s.closed()).toEqual([]);
});
