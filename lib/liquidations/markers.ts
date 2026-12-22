import { DEFAULTS } from "@/config/defaults";
import type { Side } from "@/lib/types";
import type { LiquidationMinute } from "./events";

const CFG = DEFAULTS.liq.marker;

export type LiquidationTier = "small" | "medium" | "large";

export function liquidationTier(usdt: number): LiquidationTier {
  if (usdt >= CFG.largeUsdt) return "large";
  return usdt >= CFG.mediumUsdt ? "medium" : "small";
}

/** Liquidations of one side within one candle of the chart. */
export interface CandleLiquidations {
  /** Open time of the candle, ms. */
  t: number;
  side: Side;
  usdt: number;
  tier: LiquidationTier;
}

/**
 * The minutes summed per candle of the chart's timeframe (every timeframe is whole minutes) and side, in candle order,
 * longs before shorts. Only for the candles the chart holds: the library would move a marker without a candle of its own
 * to a neighbour.
 */
export function candleLiquidations(
  minutes: Iterable<LiquidationMinute>, candles: readonly { t: number }[], candleMs: number,
): CandleLiquidations[] {
  const sums = new Map<number, Record<Side, number>>();
  for (const m of minutes) {
    const t = Math.floor(m.t / candleMs) * candleMs;
    let sum = sums.get(t);
    if (!sum) sums.set(t, (sum = { long: 0, short: 0 }));
    sum[m.side] += m.usdt;
  }
  const out: CandleLiquidations[] = [];
  if (sums.size === 0) return out;
  for (const { t } of candles) {
    const sum = sums.get(t);
    if (!sum) continue;
    for (const side of ["long", "short"] as const) {
      if (sum[side] > 0) out.push({ t, side, usdt: sum[side], tier: liquidationTier(sum[side]) });
    }
  }
  return out;
}
