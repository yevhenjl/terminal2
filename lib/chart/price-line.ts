import type { Candle, TF } from "@/lib/types";
import { candleCloseCountdownMs, formatCandleCountdown } from "./countdown";

export const UP_COLOR = "#26a69a";
export const DOWN_COLOR = "#ef5350";

export interface PriceLineInput {
  /** Last trade from `@aggTrade`; null until the first one arrives. */
  price: number | null;
  /** The forming candle (from kline). */
  candle: Candle | null;
  tf: TF;
  now: number;
  /** Exchange clock minus ours, ms. */
  offsetMs?: number;
}

export interface PriceLineState { price: number; color: string; title: string; }

/**
 * Current-price line of PRD §5: positioned by the last trade (kline arrives every 250 ms, aggTrade
 * every 100 ms), labelled with the countdown to the candle close, coloured by the candle's direction.
 */
export function priceLineState({ price, candle, tf, now, offsetMs = 0 }: PriceLineInput): PriceLineState | null {
  if (!candle) return null;
  const at = price ?? candle.c;
  return {
    price: at,
    color: at >= candle.o ? UP_COLOR : DOWN_COLOR,
    title: formatCandleCountdown(candleCloseCountdownMs(now, candle.t, tf, offsetMs)),
  };
}
