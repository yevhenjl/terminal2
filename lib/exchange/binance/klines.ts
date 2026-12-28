import { z } from "zod";
import { decimal } from "./zod";
import { DEFAULTS } from "@/config/defaults";
import { TIMEFRAMES } from "@/lib/chart/timeframes";
import { symbolSchema } from "@/lib/exchange/symbol";
import type { Candle, HtfTF, TF } from "@/lib/types";


/** One row of GET /fapi/v1/klines (PRD §2): 12 positional fields. */
const restRow = z.tuple([
  z.number().int(), // 0 openTime
  decimal, // 1 open
  decimal, // 2 high
  decimal, // 3 low
  decimal, // 4 close
  decimal, // 5 volume (base)
  z.number().int(), // 6 closeTime
  decimal, // 7 quote volume
  z.number().int(), // 8 trades
  decimal, // 9 taker buy base volume
  decimal, // 10 taker buy quote volume
  z.unknown(), // 11 ignore
]);
const restRows = z.array(restRow);

/**
 * Normalises raw REST klines to `Candle`. A row is closed when its closeTime is not after
 * `nowMs` (the forming candle has closeTime in the future).
 */
export function parseKlineRows(raw: unknown, nowMs: number): Candle[] {
  return restRows.parse(raw).map((r) => ({
    t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5], qv: r[7],
    takerBuyQv: r[10], trades: r[8], closed: r[6] <= nowMs,
  }));
}

/** Weight of GET /fapi/v1/klines by `limit` (PRD §2): 1 below 100, 2 below 500, 5 up to 1000, else 10. */
export function klinesWeight(limit: number): number {
  if (limit < 100) return 1;
  if (limit < 500) return 2;
  if (limit <= 1000) return 5;
  return 10;
}

// the timeframes of the period levels (PRD §5 «Уровни старшего таймфрейма») that the chart itself does not have
const HTF_TIMEFRAMES = ["1d", "1w"] as const satisfies readonly Exclude<HtfTF, TF>[];
const _allHtfListed: Exclude<HtfTF, TF | (typeof HTF_TIMEFRAMES)[number]> extends never ? true : never = true;
void _allHtfListed;

export const klinesQuery = z.object({
  symbol: symbolSchema,
  tf: z.enum([...TIMEFRAMES, ...HTF_TIMEFRAMES]),
  limit: z.coerce.number().int().min(1).max(1500).default(DEFAULTS.chart.historyBars),
  endTime: z.coerce.number().int().positive().optional(),
});
