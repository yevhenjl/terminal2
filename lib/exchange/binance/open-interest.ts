import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { TIMEFRAMES } from "@/lib/chart/timeframes";
import type { OIPoint, TF } from "@/lib/types";
import { decimal } from "./zod";

/** `openInterestHist` periods start at 5m, so the 1m chart shows the 5m series (PRD §8). */
export const oiPeriod = (tf: TF): TF => (tf === "1m" ? "5m" : tf);

/**
 * Binance stamps an `openInterestHist` point with the END of its period, so it is the value at the
 * close of the candle that opened one period earlier (PRD §8): `floor(ts / T) · T − T`.
 * `candleMs` is the chart timeframe, so on the 1m chart a 5m point lands on the 1m candle closing at its stamp.
 */
export const alignOiTimestamp = (ts: number, candleMs: number): number => Math.floor(ts / candleMs) * candleMs - candleMs;

const histRows = z.array(
  z.object({ sumOpenInterest: decimal, sumOpenInterestValue: decimal, timestamp: z.number().int() }),
);

/** Rows of `/futures/data/openInterestHist` as OIPoints on the candle grid, ascending; Binance's gaps stay gaps. */
export function parseOiHistRows(raw: unknown, candleMs: number): OIPoint[] {
  const byT = new Map<number, OIPoint>();
  for (const r of histRows.parse(raw)) {
    const t = alignOiTimestamp(r.timestamp, candleMs);
    byT.set(t, { t, oi: r.sumOpenInterest, oiUsdt: r.sumOpenInterestValue });
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

const openInterestAnswer = z.object({ openInterest: decimal, time: z.number().int() });

/** Answer of `/fapi/v1/openInterest`: open interest in coins and the exchange time of the sample. */
export function parseOpenInterest(raw: unknown): { oi: number; time: number } {
  const { openInterest, time } = openInterestAnswer.parse(raw);
  return { oi: openInterest, time };
}

const symbol = z.string().regex(/^[A-Z0-9]{2,20}$/, "symbol must be upper-case, e.g. BTCUSDT");

/** Query of `/api/oi`: the CHART timeframe, the proxy picks Binance's period from it. */
export const oiHistQuery = z.object({
  symbol,
  tf: z.enum(TIMEFRAMES),
  limit: z.coerce.number().int().min(1).max(DEFAULTS.oi.pageSize).default(DEFAULTS.oi.pageSize),
  endTime: z.coerce.number().int().positive().optional(),
});

export const oiLiveQuery = z.object({ symbol });

/** Whose OI the pane shows (PRD §8): Binance alone, or «Сумма Binance + Bybit» (the default). */
export const OI_SOURCES = ["binance", "sum"] as const;
export type OiSource = (typeof OI_SOURCES)[number];

/** `source` of `/api/oi` and `/api/oi/live`; Binance when absent (the behaviour before ticket 11). */
export const oiSourceQuery = z.enum(OI_SOURCES).optional().default("binance");
