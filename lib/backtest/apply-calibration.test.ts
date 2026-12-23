import { expect, test } from "vitest";
import { openDb } from "@/lib/db/open";
import { defaultSettings } from "@/lib/settings/schema";
import { SettingsStore } from "@/lib/settings/store";
import type { BacktestReport, RatingCalibration } from "@/lib/types";
import { calibrationPatch } from "./apply-calibration";
import { backtestRequest } from "./params";

const params = backtestRequest.parse({ symbols: ["AUSDT"], from: 1e12, to: 1.004e12, events: ["ratingTop"], calibrate: true });
const weights = { eff: 0, cost: 15, act: 5, setup: 10, liq: 0, vol: 55, flow: 15, ind: 0 };
const decile = { decile: 1, n: 300, hitRate: 0.6, expectancyR: 0.1, seR: 0.01, grossR: 0.4, grossSeR: 0.01, from: 0, to: 100 };
const report = (passed: boolean) => ({
  runId: "r1", status: "done", params, rating: { passed, weights, directionMode: "meanReversion", deciles: [decile], scale: [{ decile: 1, from: 3, to: 90 }, { decile: 2, from: 91, to: 95 }] } as unknown as RatingCalibration,
}) as BacktestReport;
const now = defaultSettings();

test("a calibration that held puts its weights, its mode and its deciles into the settings", () => {
  const result = calibrationPatch(report(true), now);
  if ("refused" in result) throw new Error(result.refused);
  const stored = new SettingsStore(openDb(":memory:")).update(result.patch);
  expect(stored).toMatchObject({ srWeights: weights, directionMode: "meanReversion", srThresholds: now.srThresholds });
  expect(stored.srCalibration).toEqual({
    runId: "r1", weights, directionMode: "meanReversion", thresholds: now.srThresholds, feeBps: 5, impulseMode: now.impulseMode,
    // what the decile gave on the test weeks, with the bounds it has with the new weights
    deciles: [{ decile: 1, n: 300, hitRate: 0.6, expectancyR: 0.1, from: 3, to: 90 }],
  });
});

test("nothing is taken from one that failed, from a run without one, or after the thresholds changed", () => {
  expect(calibrationPatch(report(false), now)).toEqual({ refused: expect.stringContaining("не прошли проверку") });
  expect(calibrationPatch({ ...report(true), rating: null }, now)).toHaveProperty("refused");
  expect(calibrationPatch({ ...report(true), status: "running" }, now)).toHaveProperty("refused");
  expect(calibrationPatch(report(true), { ...now, srThresholds: { ...now.srThresholds, chopThreshold: 50 } })).toEqual({ refused: expect.stringContaining("Пороги") });
});

test("a run whose costs are not the trader's cannot be applied", () => {
  const refused = (over: Partial<BacktestReport["params"]>, settings = now) => {
    const result = calibrationPatch({ ...report(true), params: { ...params, ...over } }, settings);
    return "refused" in result ? result.refused : null;
  };
  expect(refused({ feeBps: 0 })).toContain("Комиссия");
  expect(refused({}, { ...now, takerFeeBps: 4 })).toContain("Комиссия");
  expect(refused({ slippageBps: 0 })).toContain("занижены");
  expect(refused({ execution: "makerEntry", makerFeeBps: 0 })).toContain("занижены");
  expect(refused({ makerFeeBps: 0 })).toBeNull(); // no limit order in it
  expect(refused({}, { ...now, impulseMode: "volatility" })).toContain("импульса");
});
