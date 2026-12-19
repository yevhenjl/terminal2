import { expect, test } from "vitest";
import { MinMaxWindow } from "./minmax-window";

/** Brute force over the same samples: the reference the deques must match. */
function reference(samples: [number, number][], now: number, windowSec: number) {
  const inWindow = samples.filter(([s]) => s >= now - windowSec && s <= now).map(([, p]) => p);
  return { min: Math.min(...inWindow), max: Math.max(...inWindow) };
}

test("min and max match a brute-force scan on a random walk, second by second", () => {
  const w = new MinMaxWindow(300);
  const samples: [number, number][] = [];
  let price = 100;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let sec = 1000; sec < 3000; sec++) {
    price *= 1 + (rand() - 0.5) * 0.004;
    samples.push([sec, price]);
    w.push(sec, price);
    const ref = reference(samples, sec, 300);
    expect(w.min()!.price).toBe(ref.min);
    expect(w.max()!.price).toBe(ref.max);
  }
});

test("the window is inclusive: the price exactly 300 s ago still counts, 301 s ago does not", () => {
  const w = new MinMaxWindow(300);
  w.push(0, 90);
  for (let s = 1; s <= 300; s++) w.push(s, 100);
  expect(w.min()).toEqual({ sec: 0, price: 90 });
  w.push(301, 100);
  expect(w.min()!.price).toBe(100);
});

test("a gap in seconds still drops what fell out of the window", () => {
  const w = new MinMaxWindow(300);
  w.push(0, 50);
  w.push(1000, 100);
  expect(w.min()).toEqual({ sec: 1000, price: 100 });
  expect(w.max()).toEqual({ sec: 1000, price: 100 });
});

test("a second pushed again, or an older one, is ignored and cannot corrupt the extremes", () => {
  const w = new MinMaxWindow(300);
  w.push(10, 100);
  w.push(11, 90);
  w.push(11, 110); // would have evicted the 100 from the max deque and the 90 from the min deque
  expect(w.min()).toEqual({ sec: 11, price: 90 });
  expect(w.max()).toEqual({ sec: 10, price: 100 });
  w.push(5, 1);
  expect(w.min()!.price).toBe(90);
});

test("empty and cleared windows report nothing", () => {
  const w = new MinMaxWindow(300);
  expect(w.min()).toBeNull();
  w.push(1, 1);
  w.clear();
  expect(w.max()).toBeNull();
});
