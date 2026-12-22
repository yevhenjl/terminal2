import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { StripHoverStore } from "@/lib/book/hover-store";
import type { BookFrame } from "@/lib/book/order-book";
import type { Wall } from "@/lib/book/walls";
import type { ChartLevel } from "@/lib/chart/chart-level";
import { LevelHoverStore, wallAlert, wallAlertAt } from "./levels";

const { dwellMs, graceMs } = DEFAULTS.alerts.levelButton;
const level = (key: string, price: number): ChartLevel => ({ key, label: key, price });
const toY = (price: number) => 1000 - price;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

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
  store.recheck([{ ...level("PH", 502), label: "1Н PH" }], toY);
  expect(store.get()?.label).toBe("1Н PH");
  store.recheck([level("PH", 600)], toY);
  expect(store.get()).toBeNull();
  show();
  store.recheck([level("PL", 500)], toY);
  expect(store.get()).toBeNull();
});

test("an alert on a Wall stands at the first price of its bin that the market comes to", () => {
  const price = (side: Wall["side"], from: number, to: number, tick: string) => wallAlert({ side, from, to }, tick).price;
  expect(price("ask", 100, 105, "0.10")).toBe(100);
  expect(price("bid", 95, 100, "0.10")).toBe(99.9);
  // a bin of one tick is one price, on either side
  expect(price("ask", 0.0123, 0.0124, "0.0001")).toBe(0.0123);
  expect(price("bid", 0.0123, 0.0124, "0.0001")).toBe(0.0123);
});

const wall = (side: Wall["side"], from: number, usdt: number) => ({ side, from, to: from + 5, usdt }) as Wall;
const frame = (mid: number, ...walls: Wall[]) => ({ walls, mid }) as BookFrame;

test("the largest Wall of the bin counts, and only while the price has not come to it", () => {
  const both = [wall("bid", 100, 1e6), wall("ask", 100, 2e6), wall("ask", 110, 3e6)];
  expect(wallAlertAt(frame(98, ...both), 104.9, "0.1")).toEqual({ side: "ask", price: 100 });
  expect(wallAlertAt(frame(98, ...both), 105, "0.1")).toBeNull();
  // the bin holds the price: its near edge is behind
  expect(wallAlertAt(frame(102, wall("ask", 100, 1e6)), 104, "0.1")).toBeNull();
  expect(wallAlertAt(frame(102, wall("bid", 100, 1e6)), 104, "0.1")).toBeNull();
});

const offer = (f: BookFrame, price: number) => wallAlertAt(f, price, "0.1");

test("the tooltip keeps the button of a Wall that flickers, until the price comes to it, and gains one under a resting pointer", () => {
  const store = new StripHoverStore();
  const at = { x: 1, y: 2, price: 102 };
  store.move(at, frame(90), offer);
  expect(store.get()?.alert).toBeNull();
  store.frame(frame(90, wall("ask", 100, 1e6)), offer);
  expect(store.get()?.alert?.price).toBe(100);
  store.frame(frame(99), offer);
  expect(store.get()).toMatchObject({ alert: { price: 100 }, frame: { walls: [] } });
  // the pointer moves on over the bare bin
  store.move({ ...at, y: 3 }, frame(99), offer);
  vi.advanceTimersByTime(graceMs);
  expect(store.get()).toMatchObject({ y: 3, alert: null });

  store.frame(frame(99, wall("ask", 100, 1e6)), offer);
  expect(store.get()?.alert?.price).toBe(100);
  store.frame(frame(100.5, wall("ask", 100, 1e6)), offer);
  expect(store.get()?.alert).toBeNull();
});
