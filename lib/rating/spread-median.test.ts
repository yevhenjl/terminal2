import { expect, test } from "vitest";
import { parseBookTicker, parseMarkPriceArr, spreadBps } from "@/lib/exchange/binance/all-market";
import { SpreadMedian } from "./spread-median";

test("spread median over the last 5 minutes", () => {
  const m = new SpreadMedian(300_000);
  m.add("X", 0, 9);
  m.add("X", 100_000, 1);
  m.add("X", 200_000, 3);
  expect(m.median("X", 200_000)).toBe(3); // 1, 3, 9
  m.add("X", 250_000, 5);
  expect(m.median("X", 250_000)).toBe(4); // (3 + 5) / 2
  expect(m.median("X", 301_000)).toBe(3); // the sample at 0 has left: 1, 3, 5
  expect(m.median("X", 900_000)).toBeNull();
  expect(m.median("Y", 0)).toBeNull();
});

test("the samples are counted per symbol; pruneAll forgets what left the window, of every symbol", () => {
  const m = new SpreadMedian(300_000);
  m.add("X", 0, 9);
  m.add("X", 100_000, 1);
  m.add("Y", 0, 1);
  expect([m.count("X"), m.count("Y"), m.count("Z")]).toEqual([2, 1, 0]);
  m.pruneAll(300_000);
  expect([m.count("X"), m.count("Y")]).toEqual([1, 0]);
});

test("!bookTicker and !markPrice@arr@1s parsing", () => {
  expect(parseBookTicker({ e: "bookTicker", s: "BTCUSDT", b: "99.99", a: "100.01", B: "1", A: "1", u: 1, E: 1, T: 1 }))
    .toEqual({ symbol: "BTCUSDT", bid: 99.99, ask: 100.01 });
  expect(parseBookTicker({ e: "bookTicker", s: "X", b: "2", a: "1" })).toBeNull(); // crossed
  expect(parseBookTicker({ result: null, id: 1 })).toBeNull();
  expect(spreadBps(99.99, 100.01)).toBeCloseTo(2, 9); // 0.02 / 100 × 10 000
  expect(parseMarkPriceArr([
    { e: "markPriceUpdate", E: 1, s: "BTCUSDT", p: "100", i: "100", P: "100", r: "0.0001", T: 1_800_000_000_000 },
    { e: "markPriceUpdate", s: "BAD" },
  ])).toEqual([{ symbol: "BTCUSDT", rate: 0.0001, nextFundingTime: 1_800_000_000_000 }]);
  expect(parseMarkPriceArr({})).toBeNull();
});
