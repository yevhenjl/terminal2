// The calibration the trader applied on `/backtest` (PRD §12.4), as the live rating uses it (§10.6 step 5).
import type { Settings, SrCalibration } from "@/lib/types";
import type { RatingSettings } from "./rating-engine";

/** Two settings made of nested numbers, whatever the order of their keys. Runs in the browser too, where node:util is not. */
export function sameNumbers(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return Object.is(a, b);
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameNumbers(a[key as keyof typeof a], b[key as keyof typeof b]));
}

/** `auto` works as `momentum`. */
const modeOf = (mode: Settings["directionMode"]) => (mode === "auto" ? "momentum" : mode);

/**
 * The applied calibration while SR and its costs are still what they were then: with another weight, threshold, fee, Direction
 * Mode or kind of Impulse it says nothing.
 */
export function activeCalibration({ weights, thresholds, directionMode, takerFeeBps, impulseMode, calibration }: RatingSettings): SrCalibration | null {
  if (!calibration) return null;
  const same = modeOf(calibration.directionMode) === modeOf(directionMode) && calibration.feeBps === takerFeeBps && calibration.impulseMode === impulseMode
    && sameNumbers(calibration.weights, weights) && sameNumbers(calibration.thresholds, thresholds);
  return same ? calibration : null;
}

/** What the backtest had for the decile that `sr` falls into. Beyond the ends the outer deciles count. */
export function decileOf({ deciles }: SrCalibration, sr: number): SrCalibration["deciles"][number] {
  return deciles.findLast(({ from }) => sr >= from) ?? deciles[0];
}
