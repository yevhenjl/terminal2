import { expect, test } from "vitest";
import type { PriceAlert } from "@/lib/types";
import { cross, fire, firingId, mayFire, NO_SIDE, wants } from "./crossing";

const run = (level: number, prices: number[]) => {
  let state = NO_SIDE;
  return prices.map((price) => {
    const step = cross(state, level, price);
    state = step.state;
    return step.crossed;
  });
};
const alert: PriceAlert = { id: "a", symbol: "BTCUSDT", kind: "cross", trigger: "tick", repeat: false, price: 100, createdTs: 0, active: true };

test("a crossing is the price leaving one side for the other; the first price only tells the side", () => {
  expect(run(100, [99, 101, 102, 98])).toEqual([null, "long", null, "short"]);
  expect(run(100, [101])).toEqual([null]);
});

test("coming exactly to the level is a crossing, going on is not a second one, turning back is none", () => {
  expect(run(100, [99, 100, 101])).toEqual([null, "long", null]);
  expect(run(100, [99, 100, 99, 101])).toEqual([null, "long", null, "long"]);
  expect(run(100, [101, 100, 100, 99])).toEqual([null, "short", null, null]);
});

test("an alert set on the price itself waits for the price to leave it", () => {
  expect(run(100, [100, 100, 101, 99])).toEqual([null, null, null, "short"]);
});

test("each kind wants its own direction", () => {
  expect([wants({ kind: "crossUp" }, "long"), wants({ kind: "crossUp" }, "short")]).toEqual([true, false]);
  expect([wants({ kind: "crossDown" }, "long"), wants({ kind: "crossDown" }, "short")]).toEqual([false, true]);
  expect([wants({ kind: "cross" }, "long"), wants({ kind: "cross" }, "short")]).toEqual([true, true]);
});

test("one-shot: over after it fired; repeating: again only 5 minutes later, with another id", () => {
  expect(fire(alert, 1000.4, "long", 101)).toEqual({ ts: 1000, id: "a:0", side: "long", price: 101, alert: { ...alert, firedTs: 1000, active: false } });
  const repeating = fire({ ...alert, repeat: true }, 1000, "long", 101).alert;
  expect(repeating.active).toBe(true);
  expect(mayFire(repeating, 1000 + 5 * 60_000 - 1)).toBe(false);
  expect(mayFire(repeating, 1000 + 5 * 60_000)).toBe(true);
  expect(firingId(repeating)).toBe("a:1000");
});
