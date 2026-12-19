import { expect, test } from "vitest";
import { isStale } from "./stale";

test("data older than 5 s is stale, exactly 5 s is not", () => {
  expect(isStale(10_000, 5_001)).toBe(false);
  expect(isStale(10_000, 5_000)).toBe(false);
  expect(isStale(10_000, 4_999)).toBe(true);
});

test("fresh data is not stale", () => {
  expect(isStale(10_000, 10_000)).toBe(false);
});
