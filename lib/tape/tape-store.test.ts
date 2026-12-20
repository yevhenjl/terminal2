import { afterEach, describe, expect, test, vi } from "vitest";
import type { AggTrade } from "@/lib/chart/agg-delta";
import { bubbleRadius, candleSlot } from "./bubbles-primitive";
import { TapeStore } from "./tape-store";

afterEach(() => vi.useRealTimers());

function source() {
  let listener: ((t: AggTrade) => void) | null = null;
  return {
    subscribeTrades: (l: (t: AggTrade) => void) => { listener = l; return () => { listener = null; }; },
    push: (t: AggTrade) => listener?.(t),
    get subscribed() { return listener !== null; },
  };
}
let id = 1;
const big = (time: number, sell = false): AggTrade => ({ firstId: id++, lastId: id++, time, price: 100, qty: 200, sellerAggressor: sell });

describe("tape store", () => {
  test("the first print is published at once, a burst after it within redrawMs as one change", () => {
    vi.useFakeTimers();
    const src = source();
    const store = new TapeStore("BTCUSDT", src, 250);
    store.start();
    const seen: number[] = [];
    store.subscribe(() => seen.push(store.snapshot().rows.length));
    src.push(big(0));
    expect(seen).toEqual([1]);
    src.push(big(1_000, true));
    src.push(big(2_000));
    expect(seen).toEqual([1]);
    vi.advanceTimersByTime(250);
    expect(seen).toEqual([1, 3]);
    vi.advanceTimersByTime(1_000);
    expect(seen).toEqual([1, 3]);
    store.stop();
    expect(src.subscribed).toBe(false);
  });

  test("a new threshold is published; the snapshot keeps its identity otherwise", () => {
    vi.useFakeTimers();
    const store = new TapeStore("BTCUSDT", source(), 250);
    const before = store.snapshot();
    store.setTurnover(null);
    expect(store.snapshot()).toBe(before);
    store.setTurnover(1_000_000);
    expect(store.snapshot().threshold).toBe(100_000);
  });
});

describe("chart circles (PRD §8)", () => {
  test("radius grows with the square root of the sum, from 4 to 18 px", () => {
    expect(bubbleRadius(50_000, 50_000)).toBe(4);
    expect(bubbleRadius(200_000, 50_000)).toBe(8);
    expect(bubbleRadius(1e9, 50_000)).toBe(18);
    expect(bubbleRadius(10, 0)).toBe(4);
  });

  test("a print sits in its candle by its time", () => {
    expect(candleSlot(600_000 + 75_000, 300_000)).toEqual({ open: 600, frac: 0.25 });
  });
});
