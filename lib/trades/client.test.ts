import { expect, test } from "vitest";
import type { BookFrame } from "@/lib/book/order-book";
import type { Wall } from "@/lib/book/walls";
import type { ReversalPlan } from "@/lib/types";
import { bookContextOf, recordOf } from "./client";

const wall = (distPct: number, over: Partial<Wall> = {}): Wall => ({
  side: "bid", from: 99, to: 99.1, price: 99.05, usdt: 200_000.4, z: 9, firstSeen: 0, ageSec: 41.27, confirmed: true, distPct, distAtr: 1, absorbSec: 3, pulls: 1, ...over,
});
const frame = (over: Partial<BookFrame> = {}) =>
  ({ symbol: "XUSDT", status: "live", source: "bybit", imbalance: [{ pct: 0.5, value: 0.123456, partial: false }], walls: [wall(2), wall(0.4)], ...over }) as BookFrame;

test("what is kept of the order book: the spread, the imbalance and the nearest walls", () => {
  expect(bookContextOf(frame(), "XUSDT", 1.5)).toEqual({
    source: "bybit", spreadBps: 1.5, imbalance: [{ pct: 0.5, value: 0.1235 }],
    walls: [0.4, 2].map((distPct) => ({ side: "bid", price: 99.05, usdt: 200_000, distPct, ageSec: 41, confirmed: true, pulls: 1 })),
  });
  expect(bookContextOf(frame({ walls: Array.from({ length: 30 }, (_, i) => wall(i / 10)) }), "XUSDT", null)!.walls).toHaveLength(20);
});

test("a book of another coin, or one that is not live, is no book", () => {
  expect(bookContextOf(frame(), "YUSDT", 1)).toBeNull();
  expect(bookContextOf(frame({ status: "connecting" as never }), "XUSDT", 1)).toBeNull();
  expect(bookContextOf(null, "XUSDT", 1)).toBeNull();
});

test("a record keeps what the plan risks", () => {
  expect(recordOf("XUSDT", { side: "long", entry: 100, sl: 99, tp: [101, 102, 103], riskUsdt: 25, costs: {}, atr1m: null } as unknown as ReversalPlan, null)).toMatchObject({ symbol: "XUSDT", riskUsdt: 25 });
});
