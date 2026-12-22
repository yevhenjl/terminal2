import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { StripHoverStore } from "@/lib/book/hover-store";
import type { BookFrame } from "@/lib/book/order-book";
import type { Wall } from "@/lib/book/walls";
import { LevelHoverStore, levelAt, wallAlertAt, wallAlertPrice, type ChartLevel } from "./levels";

const { reachPx, dwellMs, graceMs } = DEFAULTS.alerts.levelButton;
const level = (key: string, price: number): ChartLevel => ({ key, label: key, price });
const toY = (price: number) => 1000 - price;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test("the nearest line within reach, the first one of a tie, none off the scale or before the line starts", () => {
  const at = (y: number, levels: ChartLevel[] = [level("PH", 500), level("fib", 503), level("same", 503)], x = 100) => levelAt(levels, { x, y }, toY)?.key;
  expect(at(500)).toBe("PH");
  expect(at(498)).toBe("fib");
  expect(at(500 + reachPx)).toBe("PH");
  expect(at(500 + reachPx + 1)).toBeUndefined();
  expect(at(500, [{ ...level("fib", 500), fromX: 101 }])).toBeUndefined();
  expect(at(500, [{ ...level("fib", 500), fromX: 100 }])).toBe("fib");
  expect(levelAt([level("PH", 500)], { x: 0, y: 500 }, () => null)).toBeNull();
});

test("a text counts wherever its line starts, and before a line that runs near it", () => {
  const fib = { ...level("fib", 500), fromX: 300, textBox: { left: 100, right: 200, top: 486, bottom: 500 } };
  const levels = [level("PH", 512), fib];
  expect(levelAt(levels, { x: 150, y: 489 }, toY)?.key).toBe("fib");
  expect(levelAt(levels, { x: 99, y: 489 }, toY)?.key).toBe("PH");
  expect(levelAt(levels, { x: 150, y: 485 }, () => null)).toBeNull();
});

test("the button follows the price of its level, and goes when the line moves away or is no longer drawn", () => {
  const store = new LevelHoverStore();
  const show = () => {
    store.over({ ...level("PH", 500), x: 10, y: 500, toLeft: false });
    vi.advanceTimersByTime(dwellMs);
    expect(store.get()?.price).toBe(500);
  };
  show();
  store.recheck([level("PH", 502)], toY);
  expect(store.get()).toMatchObject({ price: 502, y: 500 });
  store.recheck([level("PH", 600)], toY);
  expect(store.get()).toBeNull();
  show();
  store.recheck([level("PL", 500)], toY);
  expect(store.get()).toBeNull();
});

test("an alert on a Wall stands at the first price of its bin that the market comes to", () => {
  expect(wallAlertPrice({ side: "ask", from: 100, to: 105 }, "0.10")).toBe(100);
  expect(wallAlertPrice({ side: "bid", from: 95, to: 100 }, "0.10")).toBe(99.9);
  // a bin of one tick is one price, on either side
  expect(wallAlertPrice({ side: "ask", from: 0.0123, to: 0.0124 }, "0.0001")).toBe(0.0123);
  expect(wallAlertPrice({ side: "bid", from: 0.0123, to: 0.0124 }, "0.0001")).toBe(0.0123);
});

const wall = (side: Wall["side"], from: number, usdt: number) => ({ side, from, to: from + 5, usdt }) as Wall;
const frame = (...walls: Wall[]) => ({ walls }) as BookFrame;

test("of two Walls in one bin the larger one counts; none under the pointer, no alert", () => {
  const both = frame(wall("bid", 100, 1e6), wall("ask", 100, 2e6), wall("ask", 110, 3e6));
  expect(wallAlertAt(both, 104.9, "0.1")).toBe(100);
  expect(wallAlertAt(both, 105, "0.1")).toBeNull();
});

test("the tooltip keeps the button of a Wall that flickers, and gains one when a Wall appears under a resting pointer", () => {
  const store = new StripHoverStore();
  const at = { x: 1, y: 2, price: 102 };
  store.move(at, frame(), "0.1");
  expect(store.get()?.alertPrice).toBeNull();
  store.frame(frame(wall("ask", 100, 1e6)), "0.1");
  expect(store.get()?.alertPrice).toBe(100);
  store.frame(frame(), "0.1");
  expect(store.get()).toMatchObject({ alertPrice: 100, frame: { walls: [] } });
  // the pointer moves on over the bare bin
  store.move({ ...at, y: 3 }, frame(), "0.1");
  vi.advanceTimersByTime(graceMs);
  expect(store.get()).toMatchObject({ y: 3, alertPrice: null });
});
