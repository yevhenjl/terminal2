import { describe, expect, test } from "vitest";
import { DEFAULTS, type TurnoverThreshold } from "./defaults";

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

describe("defaults (PRD App. B)", () => {
  test("Scalp Rating weights sum to 100 (PRD §10.6)", () => {
    expect(sum(Object.values(DEFAULTS.rating.weights))).toBe(100);
  });

  test("Trade Plan exit split covers the whole position (PRD §10.7)", () => {
    expect(sum(DEFAULTS.reversal.exitSplit)).toBe(100);
  });

  test("NATR trapezoid corners are in ascending order (PRD §10.6)", () => {
    const { zeroBelowPct, fullFromPct, fullToPct, zeroAbovePct } = DEFAULTS.rating.natr5;
    expect(zeroBelowPct).toBeLessThan(fullFromPct);
    expect(fullFromPct).toBeLessThanOrEqual(fullToPct);
    expect(fullToPct).toBeLessThan(zeroAbovePct);
  });

  test("default backtest barriers are part of the barrier grid (PRD §12.3)", () => {
    const { kTp, kSl, horizonBars, grid } = DEFAULTS.backtest;
    expect(grid.kTp).toContain(kTp);
    expect(grid.kSl).toContain(kSl);
    expect(grid.horizonBars).toContain(horizonBars);
  });

  test("liquidation cascade and tape share one TurnoverThreshold shape (PRD §8)", () => {
    const thresholds: TurnoverThreshold[] = [DEFAULTS.liq.cascade, DEFAULTS.tape];
    for (const t of thresholds) {
      expect(t.minUsdt).toBeGreaterThan(0);
      expect(t.turnoverMult).toBeGreaterThan(0);
      expect(t.turnoverAvgMin).toBeGreaterThan(0);
    }
  });
});
