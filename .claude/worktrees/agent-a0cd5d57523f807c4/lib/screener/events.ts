import { z } from "zod";

/** One line of the asset list (PRD §9). */
export interface TickerRow {
  symbol: string;
  last: number;
  /** Percent change over the last 5 minutes; null until the symbol has 5 minutes of history. */
  change5mPct: number | null;
  change24hPct: number;
  quoteVolume24h: number;
}

/** The `snapshot` and `tickers` SSE payloads (PRD §10.5); `ts` is exchange time in ms. */
export interface TickersEvent {
  ts: number;
  tickers: TickerRow[];
}

const tickerRow = z.object({
  symbol: z.string(),
  last: z.number(),
  change5mPct: z.number().nullable(),
  change24hPct: z.number(),
  quoteVolume24h: z.number(),
});

/** What the browser accepts from `snapshot` and `tickers` events. */
export const tickersEvent = z.object({ ts: z.number(), tickers: z.array(tickerRow) });
