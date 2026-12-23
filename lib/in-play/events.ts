import { z } from "zod";

/** One row of «Монеты в игре» (PRD §10.8). It says how much the coin moves and carries no side. */
export interface InPlayRow {
  symbol: string;
  /** high / low − 1 of the rolling 24 h, percent. */
  rangePct: number;
  high24h: number;
  low24h: number;
  quoteVolume24h: number;
  /** Funding per 8 h, percent; null while the rate or the symbol's interval is unknown. */
  funding8hPct: number | null;
}

/** SSE `inPlay`, every `inPlay.recalcSec`: the whole list, widest range first. */
export interface InPlayEvent {
  ts: number;
  rows: InPlayRow[];
}

export const inPlayEvent = z.object({
  ts: z.number(),
  rows: z.array(z.object({
    symbol: z.string(),
    rangePct: z.number(),
    high24h: z.number(),
    low24h: z.number(),
    quoteVolume24h: z.number(),
    funding8hPct: z.number().nullable(),
  })),
});
