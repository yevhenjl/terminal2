import { describe, expect, test } from "vitest";
import { MIN_PROJECTION_FRAC, projectVolume, shouldProject } from "./volume";

const T = 900_000; // 15m

describe("projected volume at the close (PRD §8)", () => {
  test("is V_now · T / elapsed once the candle is past 25%", () => {
    // 50% of the candle elapsed: the volume doubles
    expect(projectVolume(1000, T / 2, T)).toBe(2000);
    // 75% elapsed
    expect(projectVolume(900, 0.75 * T, T)).toBeCloseTo(1200, 9);
  });

  test("the 25% floor: elapsed below 0.25·T is treated as 0.25·T, so the factor never exceeds 4", () => {
    expect(projectVolume(100, 30_000, T)).toBe(400); // 30 s into a 15m candle
    expect(projectVolume(100, 0, T)).toBe(400);
    expect(projectVolume(100, MIN_PROJECTION_FRAC * T, T)).toBe(400); // continuous at the boundary
  });

  test("a clock that runs past the close does not project below the volume already traded", () => {
    expect(projectVolume(500, T + 5000, T)).toBe(500);
  });

  test("a candle with no volume yet projects zero", () => {
    expect(projectVolume(0, T / 2, T)).toBe(0);
  });
});

describe("when the tail is shown", () => {
  test("not in the first 25% of the candle", () => {
    expect(shouldProject(0, T)).toBe(false);
    expect(shouldProject(0.25 * T - 1, T)).toBe(false);
  });

  test("from 25% on, until the candle closes", () => {
    expect(shouldProject(0.25 * T, T)).toBe(true);
    expect(shouldProject(T - 1, T)).toBe(true);
    expect(shouldProject(T, T)).toBe(false);
  });
});
