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

test("a missed close makes the series stale until a short page fills the hole; live candles wait and are merged", () => {
  const s = new CandleSeries(T, 10);
  s.seed([k(1), k(2), k(3, false)]);
  expect(s.warm(2)).toBe(true);
  expect(s.apply(k(4, false))).toBe(false); // the close of 3 never arrived (a reconnect)
  expect(s.need()).toBe("repair");
  expect(s.warm(2)).toBe(false);
  expect(s.apply(k(4, false, 77))).toBe(true); // held meanwhile
  expect(s.repair([k(2), k(3), k(4, false)])).toBe(true);
  expect(s.need()).toBe("none");
  expect(s.closed().map((c) => c.t / T)).toEqual([1, 2, 3]);
  expect(s.forming()?.c).toBe(77); // the live update wins over the page
  expect(s.warm(3)).toBe(true);
});

test("a page that does not reach the known candles means the full history again", () => {
  const s = new CandleSeries(T, 10);
  s.seed([k(1), k(2), k(3, false)]);
  s.apply(k(9));
  expect(s.repair([k(7), k(8), k(9), k(10, false)])).toBe(false);
  expect(s.need()).toBe("full");
  expect(s.closed()).toEqual([]);
});
