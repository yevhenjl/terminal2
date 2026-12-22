// Liquidity sweep (PRD §5, H22): the price takes the stops beyond a level and comes back. Pure, shared with the backtest.

import type { Candle } from "@/lib/types";

export interface SweepLevel {
  /** The side the stops are on: above a High or a resistance, below a Low or a support. */
  edge: "high" | "low";
  price: number;
}

/** The price is on the inner side of the level, or exactly on it. */
export const isInside = (price: number, level: SweepLevel): boolean => (level.edge === "high" ? price <= level.price : price >= level.price);

/**
 * True when the newest of the closed candles completes a sweep: its wick, or the whole close of the candle before it,
 * went beyond the level, and it closed back. Every other candle given must have closed on the inner side: a price that
 * lives beyond a level and only tests it from there sweeps nothing.
 */
export function isSwept(candles: readonly Pick<Candle, "h" | "l" | "c">[], level: SweepLevel): boolean {
  const last = candles.at(-1);
  const prev = candles.at(-2);
  if (!last || !prev || candles.length < 3) return false;
  if (!isInside(last.c, level) || !candles.slice(0, -2).every((c) => isInside(c.c, level))) return false;
  return !isInside(prev.c, level) || !isInside(level.edge === "high" ? last.h : last.l, level);
}
