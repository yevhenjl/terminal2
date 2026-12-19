import { expect, test } from "vitest";
import { LatencyStats } from "./latency-stats";

test("percentiles of the samples; null before the first one", () => {
  const stats = new LatencyStats();
  expect(stats.summary()).toBeNull();
  for (let i = 1; i <= 100; i++) stats.add(i);
  expect(stats.summary()).toEqual({ count: 100, p50: 50, p95: 95, max: 100 });
});

test("the clock offset against the exchange is applied when reading", () => {
  const stats = new LatencyStats();
  stats.add(2400); // our clock 2.3 s ahead of the exchange: the real lag is 100 ms
  expect(stats.summary(-2300)).toMatchObject({ p50: 100, max: 100 });
});

test("keeps only the last `size` samples; skips non-numbers", () => {
  const stats = new LatencyStats(3);
  for (const x of [900, 900, 900, 10, 20, 30, Number.NaN]) stats.add(x);
  expect(stats.summary()).toEqual({ count: 3, p50: 20, p95: 30, max: 30 });
  stats.clear();
  expect(stats.summary()).toBeNull();
});
