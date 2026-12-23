import { sameNumbers } from "@/lib/rating/calibration";
import type { BacktestReport, Settings } from "@/lib/types";

/**
 * What a calibration changes in the settings once the trader confirms it (PRD §12.4), or why it may not. Only one that held
 * out of sample is taken: a set that failed would take «не откалиброван» away for nothing.
 */
export function calibrationPatch(
  { runId, status, params, rating }: BacktestReport, now: Pick<Settings, "srThresholds">,
): { patch: Pick<Settings, "srWeights" | "directionMode" | "srCalibration"> } | { refused: string } {
  if (status !== "done" || !rating) return { refused: "В этом прогоне веса не подбирались" };
  if (!rating.passed) return { refused: "Подобранные веса не прошли проверку" };
  const { thresholds } = params.rating;
  if (!sameNumbers(thresholds, now.srThresholds)) return { refused: "Пороги рейтинга с тех пор изменились: подберите веса заново" };
  const { weights, directionMode } = rating;
  const deciles = rating.deciles.map(({ decile, n, hitRate, expectancyR, from, to }) => ({ decile, n, hitRate, expectancyR, from, to }));
  return { patch: { srWeights: weights, directionMode, srCalibration: { runId, weights, thresholds, directionMode, deciles } } };
}
