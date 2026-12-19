import { z } from "zod";
import type { Side, Signal } from "@/lib/types";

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

/**
 * One row of the «Импульс ≥5%/5m» tab (PRD §10.2): the latest Impulse Signal of a symbol. `active`
 * while the condition holds, `tail` for 10 minutes after (grey, «сигнал X мин назад»); `expired`
 * only appears in the journal, when the row leaves the table.
 */
export interface ImpulseRow {
  /** The id of the Signal the row belongs to. */
  id: string;
  symbol: string;
  side: Side;
  state: "active" | "tail" | "expired";
  /** M₅ in percent with its sign (M↑₅ for long, M↓₅ for short; the range in «Волатильность» mode); frozen in the tail. */
  m5Pct: number;
  /** Simple return over 5 minutes, percent; null without 5 minutes of history. Frozen in the tail. */
  r5Pct: number | null;
  /** Signal time: when the Signal was raised (exchange ms). */
  since: number;
  /** When the condition stopped holding, or null while active. */
  tailSince: number | null;
  /** «Изменение OI за 15 мин», percent, from Bybit (live, also in the tail); null = «нет данных». */
  oiChg15mPct: number | null;
}

/** `snapshot`: everything on connect (PRD §10.5). */
export interface SnapshotEvent extends TickersEvent {
  impulses: ImpulseRow[];
}

/** `diff`: the Signal rows that changed in the last second, and the ones that left (by symbol). */
export interface DiffEvent {
  ts: number;
  impulses: ImpulseRow[];
  removed: string[];
}

/** `signal`: a new Signal, for the counter pulse and (later) notifications. */
export interface SignalEvent {
  ts: number;
  signal: Signal;
}

const side = z.enum(["long", "short"]);
const impulseRow = z.object({
  id: z.string(),
  symbol: z.string(),
  side,
  state: z.enum(["active", "tail", "expired"]),
  m5Pct: z.number(),
  r5Pct: z.number().nullable(),
  since: z.number(),
  tailSince: z.number().nullable(),
  // a server from before ticket 11 sends no OI column
  oiChg15mPct: z.number().nullable().default(null),
});

/** `snapshot`: a server from before ticket 09 sends no `impulses`, read as none. */
export const snapshotEvent = tickersEvent.extend({ impulses: z.array(impulseRow).default([]) });
export const diffEvent = z.object({ ts: z.number(), impulses: z.array(impulseRow), removed: z.array(z.string()) });
export const signalEvent = z.object({
  ts: z.number(),
  signal: z.object({
    id: z.string(),
    ts: z.number(),
    symbol: z.string(),
    kind: z.enum(["breakout15m", "impulse5m"]),
    side,
    movePct: z.number().optional(),
  }),
});
