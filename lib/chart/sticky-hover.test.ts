import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StickyHover } from "./sticky-hover";

interface Thing { id: string; x: number; button: boolean }
const wall = (x: number, id = "wall"): Thing => ({ id, x, button: true });
const plain = (x: number): Thing => ({ id: "bin", x, button: false });
const make = (dwellMs = 0) => new StickyHover<Thing>({ sticky: (v) => v.button, same: (a, b) => a.id === b.id, dwellMs, graceMs: 250 });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test("a plain value follows the pointer; a sticky one stays where it came up and waits for the pointer to come back", () => {
  const store = make();
  store.over(plain(1));
  store.over(plain(2));
  expect(store.get()?.x).toBe(2);
  store.over(wall(3));
  store.over(wall(4));
  expect(store.get()).toEqual(wall(3));

  // off it and back within the grace: nothing changed; the next leave has the whole grace again
  store.over(plain(5));
  vi.advanceTimersByTime(200);
  store.over(wall(6));
  vi.advanceTimersByTime(1000);
  expect(store.get()).toEqual(wall(3));
  store.over(plain(7));
  store.over(plain(8));
  vi.advanceTimersByTime(249);
  expect(store.get()).toEqual(wall(3));
  vi.advanceTimersByTime(1);
  expect(store.get()).toEqual(plain(8));
});

test("the pointer on the popover holds it, whatever the chart says; leaving starts the grace", () => {
  const store = make();
  store.over(wall(1));
  store.over(null); // the pointer left the canvas for the popover
  store.hold(true);
  vi.advanceTimersByTime(10_000);
  expect(store.get()).toEqual(wall(1));
  store.hold(false);
  vi.advanceTimersByTime(250);
  expect(store.get()).toBeNull();
});

test("a popover that went away under the pointer does not hold the next value back", () => {
  const store = make();
  store.over(wall(1));
  store.hold(true);
  store.over(plain(2)); // back on the chart, and nobody said that the pointer left the popover
  vi.advanceTimersByTime(250);
  expect(store.get()).toEqual(plain(2));
});

test("with a dwell a crossed value never shows; one the pointer rests on does, where the pointer is by then", () => {
  const store = make(150);
  store.over(wall(1, "a"));
  vi.advanceTimersByTime(100);
  store.over(wall(2, "b"));
  vi.advanceTimersByTime(100);
  store.over(null);
  vi.advanceTimersByTime(1000);
  expect(store.get()).toBeNull();
  store.over(wall(3, "a"));
  vi.advanceTimersByTime(100);
  store.over(wall(4, "a"));
  vi.advanceTimersByTime(50);
  expect(store.get()).toEqual(wall(4, "a"));
});

test("`clear` drops it, held or not, and a late timer brings nothing back", () => {
  const store = make();
  const listener = vi.fn();
  store.subscribe(listener);
  store.over(wall(1));
  store.over(plain(2));
  store.hold(true);
  store.clear();
  vi.advanceTimersByTime(1000);
  expect(store.get()).toBeNull();
  expect(listener).toHaveBeenCalledTimes(2);
  // not held any more
  store.over(wall(3));
  store.over(null);
  vi.advanceTimersByTime(250);
  expect(store.get()).toBeNull();
});
