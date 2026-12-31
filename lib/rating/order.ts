// The two orders of «Топ для скальпа» (PRD §10.6 step 5). SR tells which coins have a setup; how far a coin goes in five minutes for
// what a round trip costs is another question, and for a scalp the first one (`.scratch/arena-recommendations/RESULTS.md`).

import type { ScalpRatingRow } from "./events";

export const TOP_ORDERS = ["move", "sr"] as const;
export type TopOrder = (typeof TOP_ORDERS)[number];

type Rated = Pick<ScalpRatingRow, "symbol" | "sr"> & { features: Pick<ScalpRatingRow["features"], "costRatio"> };

/** NATR₅ over the round trip (fee and spread): how many times a usual 5m candle covers it. Null without a spread. */
export function moveToCost({ features: { costRatio } }: Pick<Rated, "features">): number | null {
  return costRatio !== null && costRatio > 0 ? 1 / costRatio : null;
}

/** The most move for the costs first; of equal ones the higher SR, and those without a spread last. */
export function byMoveToCost<T extends Rated>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => (moveToCost(b) ?? 0) - (moveToCost(a) ?? 0) || b.sr - a.sr || a.symbol.localeCompare(b.symbol));
}
