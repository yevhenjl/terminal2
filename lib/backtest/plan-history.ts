import { DEFAULTS } from "@/config/defaults";
import { sameNumbers } from "@/lib/rating/calibration";
import { enoughHistory } from "@/lib/reversal/history";
import type { BacktestParams, ReversalReport, Settings } from "@/lib/types";

const { slippageBps: SLIPPAGE } = DEFAULTS.backtest;

/** What the Triggers of now depend on: a run with other values says nothing of them. */
export type PlanSettings = Pick<Settings, "reversalWeights" | "takerFeeBps" | "impulseMode">;

export type PlanHistories = ReversalReport["history"];

/** The weights of E that work now: those of the applied calibration, or App. B. */
export const weightsOfE = ({ reversalWeights }: Pick<Settings, "reversalWeights">) => reversalWeights?.weights ?? DEFAULTS.reversal.weights;

/**
 * Whether a run measured the plan as the card offers it now: the same E and the trader's fee with the usual slippage. One made
 * for a look at other costs says nothing of it, and one over the days the applied weights were fitted to would praise them.
 */
const measures = (params: BacktestParams, now: PlanSettings): boolean =>
  sameNumbers(params.reversalWeights, weightsOfE(now)) && params.feeBps === now.takerFeeBps && params.impulseMode === now.impulseMode
  && params.slippageBps === SLIPPAGE.defaultBps && !(now.reversalWeights && params.from < now.reversalWeights.trainedTo && params.to > now.reversalWeights.trainedFrom);

/**
 * The line «В похожих случаях» of the plan card (PRD §10.7) for either side: from the latest run that measured what the card
 * offers and had enough of such trades, so that a look at one coin does not take the place of a large run; without one from
 * the latest that had any.
 */
export function planHistories(runs: Iterable<{ params: BacktestParams; history: PlanHistories }>, now: PlanSettings): PlanHistories {
  const found: PlanHistories = { long: null, short: null };
  for (const { params, history } of runs) {
    if (!measures(params, now)) continue;
    for (const side of ["long", "short"] as const) {
      if (found[side] === null || (!enoughHistory(found[side]) && enoughHistory(history[side]))) found[side] = history[side];
    }
    if (enoughHistory(found.long) && enoughHistory(found.short)) break;
  }
  return found;
}
