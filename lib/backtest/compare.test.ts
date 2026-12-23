import { expect, test } from "vitest";
import type { Side } from "@/lib/types";
import { Baseline } from "./baseline";
import { compare, DailyMean, type Sample } from "./compare";

const DAY = 86_400_000;
const FROM = Date.parse("2026-11-10T00:00:00Z");
const outcomes = (...r: number[]) => ({ r: Float32Array.from(r), outcome: Int8Array.from(r, (x) => (x > 0 ? 1 : -1)) });
const sample = (entryTs: number, r: number[], over: Partial<Sample> = {}): Sample => ({ event: "e", side: "long", entryTs, outcomes: outcomes(...r), inBaseline: true, ...over });

test("the baseline of an event: the average of the other coins at that moment, on that side, with that variant", () => {
  const baseline = new Baseline(FROM, FROM + DAY, 2);
  const add = (t: number, side: Side, ...r: number[]) => baseline.add(t, side, outcomes(...r));
  add(FROM, "long", 1, 0.5); // the coin itself
  add(FROM, "long", -1, NaN); // its limit order was not filled
  add(FROM, "long", 0.5, 2);
  add(FROM, "short", 9, 9);
  add(FROM + DAY, "long", 9, 9);
  expect(baseline.others(FROM, "long", 0, 1)).toBeCloseTo(-0.25);
  expect(baseline.others(FROM, "long", 1, 0.5)).toBeCloseTo(2);
  // the coin was outside the Universe: it is not in the sum
  expect(baseline.others(FROM, "long", 0, null)).toBeCloseTo(0.5 / 3);
  expect(baseline.others(FROM + DAY, "long", 0, 9)).toBeNull();
  expect(baseline.others(FROM + 300_000, "long", 0, null)).toBeNull();

  expect(compare([sample(FROM, [1, 0.5]), sample(FROM + DAY, [9, 9])], 0, baseline)).toEqual({
    n: 2, hitRate: 1, avgR: 5, seR: null,
    // only the first one has others next to it
    baseline: { n: 1, avgR: expect.closeTo(-0.25), edgeR: expect.closeTo(1.25), edgeSeR: null },
  });
});

test("a coin outside the Universe is compared with all that were in it, and nothing of its own is taken off", () => {
  const baseline = new Baseline(FROM, FROM + DAY, 1);
  baseline.add(FROM, "long", outcomes(1));
  baseline.add(FROM, "long", outcomes(0.5));
  expect(compare([sample(FROM, [-1], { inBaseline: false })], 0, baseline)!.baseline).toMatchObject({ n: 1, avgR: expect.closeTo(0.75), edgeR: expect.closeTo(-1.75) });
});

test("an order that was not filled is no trade of that variant; no trade, no line; no baseline asked for, none given", () => {
  const list = [sample(FROM, [1, NaN]), sample(FROM, [-0.5, NaN])];
  expect(compare(list, 0, null)).toEqual({ n: 2, hitRate: 0.5, avgR: 0.25, seR: null, baseline: null });
  expect(compare(list, 1, null)).toBeNull();
});

test("the error counts days, not trades: a hundred copies of a day's result are no more certain than one", () => {
  const days = [1, -1, 0.5, 0, 2, -0.5];
  const of = (copies: number) => {
    const mean = new DailyMean();
    days.forEach((r, d) => { for (let i = 0; i < copies; i++) mean.add(FROM + d * DAY + i * 60_000, r); });
    return mean;
  };
  // s / √6 of the six numbers, by hand: mean 1/3, squares 5.8333
  expect(of(1).mean).toBeCloseTo(1 / 3);
  expect(of(1).error).toBeCloseTo(Math.sqrt(5.83333 / 5 / 6), 5);
  expect(of(100).error).toBeCloseTo(of(1).error!, 10);
});

test("four days say nothing of the error", () => {
  const mean = new DailyMean();
  for (let d = 0; d < 4; d++) mean.add(FROM + d * DAY, d);
  expect(mean.error).toBeNull();
  mean.add(FROM + 4 * DAY, 4);
  expect(mean.error).toBeGreaterThan(0);
});
