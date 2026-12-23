import type { Candle } from "@/lib/types";

/** Seconds from the open of a 1m candle to its last one. */
export const MINUTE_SPAN = 59;

/** A price from second `sec` of its minute on. */
export interface PathPoint {
  sec: number;
  price: number;
}

/**
 * The way of the price through a 1m candle, as far as the candle tells: open → first extreme → second extreme → close,
 * spread evenly over `span` seconds. The order of high and low is a guess from the candle's colour. Shared by the cold
 * start of the Impulse (PRD §10.2) and the backtest.
 */
export function minutePath(c: Pick<Candle, "o" | "h" | "l" | "c">, span = MINUTE_SPAN): PathPoint[] {
  const [first, second] = c.c >= c.o ? [c.l, c.h] : [c.h, c.l];
  if (span < 3) return [{ sec: span, price: c.c }];
  return [c.o, first, second, c.c].map((price, i) => ({ sec: Math.round((span * i) / 3), price }));
}
