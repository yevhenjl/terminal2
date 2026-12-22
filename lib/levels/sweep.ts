// Liquidity sweep (PRD §5, H22): the price takes the stops beyond a level and comes back. Pure, shared with the backtest.

import type { Candle } from "@/lib/types";

export interface SweepLevel {
  /** The side the stops are on: above a High or a resistance, below a Low or a support. */
  edge: "high" | "low";
  price: number;
}

/**
 * True when the newest of the last three closed candles completes a sweep: its wick, or the whole close of the candle
 * before it, went beyond the level, and it closed back. The candle before the sweep must have closed on the inner side,
 * so a price that comes down to a level from beyond it is no sweep.
 */
export function isSwept(candles: readonly Pick<Candle, "h" | "l" | "c">[], { edge, price }: SweepLevel): boolean {
  const [before, prev, last] = candles.slice(-3);
  if (!last) return false;
  const sign = edge === "high" ? 1 : -1;
  const inside = (c: Pick<Candle, "c">) => sign * (c.c - price) <= 0;
  const beyond = (c: Pick<Candle, "h" | "l">) => sign * ((edge === "high" ? c.h : c.l) - price) > 0;
  if (!inside(last)) return false;
  return inside(prev) ? beyond(last) : inside(before);
}
