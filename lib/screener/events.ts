import { z } from "zod";
import { endedPlan, reversalRow, type EndedPlan, type ReversalRow } from "@/lib/reversal/events";
import { alertsSnapshot, type AlertFiring } from "@/lib/alerts/events";
import { inPlayEvent, type InPlayEvent } from "@/lib/in-play/events";
import { wakingEvent, type WakingEvent } from "@/lib/waking/events";
import { ratingEvent, type RatingEvent } from "@/lib/rating/events";
import type { BreakoutState, PriceAlert, Side, Signal } from "@/lib/types";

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
  /** Only while the server's own prices are older than `ws.lag.maxSec` (PRD §15): how old, ms. */
  lateMs?: number;
}

const tickerRow = z.object({
  symbol: z.string(),
  last: z.number(),
  change5mPct: z.number().nullable(),
  change24hPct: z.number(),
  quoteVolume24h: z.number(),
});

/** What the browser accepts from `snapshot` and `tickers` events. */
export const tickersEvent = z.object({ ts: z.number(), tickers: z.array(tickerRow), lateMs: z.number().optional() });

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
  /** RVOL of the forming 5m candle (projected, PRD §10.2); null outside the warmed-up Universe. */
  rvol5m: number | null;
}

/** A move of 10% and more within an hour (PRD §10.2.1), on the same tab under a mark of its own. One row a symbol. */
export interface HourMoveRow {
  id: string;
  symbol: string;
  side: Side;
  /** `tail`: the move no longer holds; the row stays grey for 10 minutes. */
  state: "active" | "tail";
  /** From the lowest (long) or highest (short) price of the last 60 minutes, percent with its sign; frozen in the tail. */
  m60Pct: number;
  since: number;
  tailSince: number | null;
  /** As in `ImpulseRow`. */
  oiChg15mPct: number | null;
}

/**
 * One row of the «Пробой ЛОНГ» / «Пробой ШОРТ» tabs (PRD §10.3, §10.5): the Breakout Signal of a symbol and
 * side. `expired` only appears in the journal, when the row leaves the table.
 */
export interface BreakoutRow {
  id: string;
  symbol: string;
  side: Side;
  state: BreakoutState | "expired";
  /** H_N for long, L_N for short; frozen from the break on. */
  level: number;
  /** The price the row was computed at. */
  price: number;
  /** Distance from the level in the direction of the break, % and ATR: negative = not reached yet. */
  distPct: number;
  distAtr: number;
  /** RVOL of the forming 15m candle (of the confirming one while «Подтверждён»). */
  rvol: number | null;
  /** ΔOI over 45 min (3 candles of 15m), %, from Bybit; null = «нет данных». */
  oiChg3Pct: number | null;
  /** Breakout Strength 0…100. */
  strength: number;
  /** «перегрет»: the breakout candle's body is above 3·ATR. */
  overheated: boolean;
  /** When the Signal was raised. */
  since: number;
  /** When the row entered its current state. */
  stateSince: number;
}

/** Warm-up of the Universe (PRD §10.1): `ready` of `total` symbols have their 15m and 5m history. */
export interface WarmupStatus {
  ready: number;
  total: number;
}

/** `snapshot`: everything on connect (PRD §10.5). */
export interface SnapshotEvent extends TickersEvent {
  impulses: ImpulseRow[];
  hourMoves: HourMoveRow[];
  breakouts: BreakoutRow[];
  warmup: WarmupStatus;
  /** The last Scalp Rating recalculation (PRD §10.6); null before the first one. */
  rating: RatingEvent | null;
  /** «Монеты в игре» (PRD §10.8); null before the 24h numbers are loaded. */
  inPlay: InPlayEvent | null;
  /** «Просыпаются» (PRD §10.11); null before the first list. */
  waking: WakingEvent | null;
  /** The Reversal Setups (PRD §10.7). */
  reversals: ReversalRow[];
  endedPlans: EndedPlan[];
  /** The active Price Alerts (PRD §13.4), and what fired in the last hours, for a page that was closed. */
  alerts: PriceAlert[];
  firings: AlertFiring[];
}

/** `diff`: the Signal rows that changed in the last second, and the ones that left (by symbol). */
export interface DiffEvent {
  ts: number;
  impulses: ImpulseRow[];
  removed: string[];
  hourMoves: HourMoveRow[];
  removedHourMoves: string[];
  /** Breakout rows that changed, and the ones that left (`SYMBOL:side`). */
  breakouts: BreakoutRow[];
  removedBreakouts: string[];
  /** Sent when it changed. */
  warmup?: WarmupStatus;
}

/** `signal`: a new Signal, for the counter pulse and (later) notifications. */
export interface SignalEvent {
  ts: number;
  signal: Signal;
}

const side = z.enum(["long", "short"]);
export const impulseRow = z.object({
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
  // a server from before ticket 12 sends no RVOL column
  rvol5m: z.number().nullable().default(null),
});
const hourMoveRow = z.object({
  id: z.string(), symbol: z.string(), side, state: z.enum(["active", "tail"]), m60Pct: z.number(), since: z.number(),
  tailSince: z.number().nullable(), oiChg15mPct: z.number().nullable(),
});
export const breakoutRow = z.object({
  id: z.string(),
  symbol: z.string(),
  side,
  state: z.enum(["preparing", "breaking", "confirmed", "failed", "expired"]),
  level: z.number(),
  price: z.number(),
  distPct: z.number(),
  distAtr: z.number(),
  rvol: z.number().nullable(),
  oiChg3Pct: z.number().nullable(),
  strength: z.number(),
  overheated: z.boolean(),
  since: z.number(),
  stateSince: z.number(),
});
const warmupStatus = z.object({ ready: z.number(), total: z.number() });

/** `snapshot`: a server from before ticket 09 sends no `impulses`, read as none. */
// A server from before ticket 12 sends no breakouts and no warm-up, read as none
export const snapshotEvent = tickersEvent.extend({
  impulses: z.array(impulseRow).default([]),
  // a server from before ticket 54 sends no hour moves
  hourMoves: z.array(hourMoveRow).default([]),
  breakouts: z.array(breakoutRow).default([]),
  warmup: warmupStatus.default({ ready: 0, total: 0 }),
  // a server from before ticket 27 sends no rating
  rating: ratingEvent.nullable().default(null),
  // a server from before ticket 50 sends no «Монеты в игре»
  inPlay: inPlayEvent.nullable().default(null),
  // a server from before «Просыпаются» sends none
  waking: wakingEvent.nullable().default(null),
  // a server from before ticket 37 sends no Reversal Setups
  reversals: z.array(reversalRow).default([]),
  endedPlans: z.array(endedPlan).default([]),
  // a server from before ticket 34 sends no alerts
  ...alertsSnapshot,
});
export const diffEvent = z.object({
  ts: z.number(),
  impulses: z.array(impulseRow).default([]),
  removed: z.array(z.string()).default([]),
  hourMoves: z.array(hourMoveRow).default([]),
  removedHourMoves: z.array(z.string()).default([]),
  breakouts: z.array(breakoutRow).default([]),
  removedBreakouts: z.array(z.string()).default([]),
  warmup: warmupStatus.optional(),
});
export const signalEvent = z.object({
  ts: z.number(),
  signal: z.object({
    id: z.string(),
    ts: z.number(),
    symbol: z.string(),
    kind: z.enum(["breakout15m", "impulse5m"]),
    side,
    movePct: z.number().optional(),
    state: z.enum(["preparing", "breaking", "confirmed", "failed"]).optional(),
    level: z.number().optional(),
    strength: z.number().optional(),
    rvol: z.number().optional(),
    sr: z.number().optional(),
  }),
});
