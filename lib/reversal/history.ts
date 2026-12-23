import { DEFAULTS } from "@/config/defaults";
import type { PlanHistory } from "@/lib/types";

/** Enough trades of the backtest to judge a plan by (PRD §12.4). */
export const enoughHistory = (history: PlanHistory | null): history is PlanHistory => history !== null && history.n >= DEFAULTS.backtest.minEvents;

/** The backtest confirmed that such plans earn after costs, by more than chance: only then is H24 critical (PRD §11). */
export const isConfirmed = (history: PlanHistory | null): boolean =>
  enoughHistory(history) && history.seR !== null && history.expectancyR > 2 * history.seR;
