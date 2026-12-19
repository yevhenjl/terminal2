import { expect, test } from "vitest";
import { applyWarmup, isWarmedUp, warmupBars } from "./warmup";

test("an indicator of period N needs 3·N candles (PRD §5)", () => {
  expect(warmupBars(14)).toBe(42);
  expect(warmupBars(20)).toBe(60);
});

test("it is shown from the 3·N-th candle on", () => {
  expect(isWarmedUp(41, 14)).toBe(false);
  expect(isWarmedUp(42, 14)).toBe(true);
});

test("applyWarmup blanks the first 3·N - 1 values and keeps the rest", () => {
  const values = [1, 2, 3, 4, 5, 6, 7];
  expect(applyWarmup(values, 2)).toEqual([null, null, null, null, null, 6, 7]);
});

test("a series shorter than the warm-up is blank throughout", () => {
  expect(applyWarmup([1, 2, 3], 14)).toEqual([null, null, null]);
});
