import { DEFAULTS } from "@/config/defaults";
import { sameNumbers } from "@/lib/rating/calibration";
import type { BacktestReport, Settings } from "@/lib/types";
import { lastTraining } from "./params";

const { slippageBps: SLIPPAGE, feeBps: FEE } = DEFAULTS.backtest;

const REFUSED = {
  none: "В этом прогоне веса не подбирались",
  failed: "Подобранные веса не прошли проверку",
  fee: "Комиссия в прогоне не та, что в настройках: подберите веса с ней",
  impulse: "Вид импульса в прогоне не тот, что в настройках: подберите веса заново",
};

/**
 * What a calibration changes in the settings once the trader confirms it (PRD §12.4), or why it may not. Only one that held
 * out of sample is taken, and only with the costs the trader really has: a run without them would call R before costs a profit.
 */
export function calibrationPatch(
  { runId, status, params, rating }: BacktestReport, now: Pick<Settings, "srThresholds" | "takerFeeBps" | "impulseMode">,
): { patch: Pick<Settings, "srWeights" | "directionMode" | "srCalibration"> } | { refused: string } {
  if (status !== "done" || !rating) return { refused: REFUSED.none };
  if (!rating.passed) return { refused: REFUSED.failed };
  const { rating: { thresholds }, feeBps, impulseMode } = params;
  if (!sameNumbers(thresholds, now.srThresholds)) return { refused: "Пороги рейтинга с тех пор изменились: подберите веса заново" };
  if (feeBps !== now.takerFeeBps) return { refused: REFUSED.fee };
  if (params.slippageBps < SLIPPAGE.defaultBps || (params.execution === "makerEntry" && params.makerFeeBps < FEE.makerEntry.entry)) {
    return { refused: "Издержки в прогоне занижены: подберите веса с обычным проскальзыванием и комиссией лимита" };
  }
  if (impulseMode !== now.impulseMode) return { refused: REFUSED.impulse };
  const { weights, directionMode } = rating;
  // what each decile gave is known of the test weeks, where its bounds are is a matter of the weights that go live
  const deciles = rating.scale.flatMap(({ decile, from, to }) => {
    const tested = rating.deciles.find((d) => d.decile === decile);
    return tested ? [{ decile, n: tested.n, hitRate: tested.hitRate, expectancyR: tested.expectancyR, from, to }] : [];
  });
  return { patch: { srWeights: weights, directionMode, srCalibration: { runId, weights, thresholds, directionMode, feeBps, impulseMode, deciles } } };
}

/** The same for the weights of E (PRD §10.7), which are fitted with entries at the market whatever the run's execution. */
export function reversalWeightsPatch(
  { runId, status, params, reversal }: BacktestReport, now: Pick<Settings, "takerFeeBps" | "impulseMode">,
): { patch: Pick<Settings, "reversalWeights"> } | { refused: string } {
  const calibration = reversal?.calibration;
  if (status !== "done" || !calibration) return { refused: REFUSED.none };
  if (!calibration.passed) return { refused: REFUSED.failed };
  if (params.feeBps !== now.takerFeeBps) return { refused: REFUSED.fee };
  if (params.slippageBps < SLIPPAGE.defaultBps) return { refused: "Издержки в прогоне занижены: подберите веса с обычным проскальзыванием" };
  if (params.impulseMode !== now.impulseMode) return { refused: REFUSED.impulse };
  const { from: trainedFrom, to: trainedTo } = lastTraining(params);
  return { patch: { reversalWeights: { runId, weights: calibration.weights, trainedFrom, trainedTo } } };
}
