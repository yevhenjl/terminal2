import { z } from "zod";

/** One row of «Просыпаются» (PRD §10.11): how much more than usual the coin trades. It carries no side. */
export interface WakingRow {
  symbol: string;
  /** Turnover of the last 60 minutes to the coin's own usual hour. */
  times: number;
  /** Turnover of the last 60 minutes, USDT. */
  hourTurnover: number;
  /** high / low − 1 of the rolling 24 h, percent. */
  rangePct: number;
  change24hPct: number;
  /** Change of OI over 15 minutes, percent; null = «нет данных». */
  oiChg15mPct: number | null;
  /** Pumps of its last year (PRD §10.10); null for a coin that is not on «Пампы»: fewer than 3 of them, or not counted yet. */
  pumps: number | null;
  /** The first group of «Пампы», «Сильные и независимые от BTC». */
  strong: boolean;
  /** When it came into the list, exchange ms. After a restart of the server: when it was first seen there. */
  since: number;
  /** Change of the price since then, percent; null while the price is not known. */
  sincePct: number | null;
}

/** SSE `waking`, every `waking.recalcSec`: the whole list, the first group of «Пампы» first, then the most unusual. */
export interface WakingEvent {
  ts: number;
  rows: WakingRow[];
  /** Coins whose last hour is known, of all: until most are, a short list does not mean a quiet market. */
  known: number;
  total: number;
}

export const wakingEvent = z.object({
  ts: z.number(),
  rows: z.array(z.object({
    symbol: z.string(), times: z.number(), hourTurnover: z.number(), rangePct: z.number(), change24hPct: z.number(),
    oiChg15mPct: z.number().nullable(), pumps: z.number().nullable(), strong: z.boolean(), since: z.number(), sincePct: z.number().nullable().default(null),
  })),
  known: z.number(), total: z.number(),
});
