// A recorded plan of the manual calculator («Журнал», .scratch/trade-journal/spec.md): what it holds and how it goes on. Pure:
// the journal feeds it live prices, or the 1m candles of the time nobody looked. Nothing is sent to an exchange.

import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { symbolSchema } from "@/lib/exchange/symbol";
import { M5_MS } from "@/lib/reversal/leg";
import { breakEven, costShare } from "@/lib/reversal/plan";
import { minuteAtr } from "@/lib/reversal/trade-check";
import type { Candle } from "@/lib/types";
import type { OpenPlan } from "./open-risk";

const { exitSplit, timeStopBars, maxPlanBars, manual, check } = DEFAULTS.reversal;
const CFG = DEFAULTS.trades;
const MIN_MS = 60_000;

const price = z.number().positive();
/** What the page knew of the order book: no archive has it. */
const bookContext = z.object({
  source: z.string().max(20), spreadBps: z.number().nullable(),
  imbalance: z.array(z.object({ pct: z.number(), value: z.number().nullable() })).max(10),
  walls: z.array(z.object({
    side: z.enum(["bid", "ask"]), price, usdt: z.number(), distPct: z.number(), ageSec: z.number(), confirmed: z.boolean(), pulls: z.number(),
  })).max(20),
});
export type BookContext = z.infer<typeof bookContext>;

/** Body of `POST /api/trades`: the plan as the card shows it. The entry is a wish, the server enters at its own price. */
export const newTrade = z.object({
  symbol: symbolSchema, side: z.enum(["long", "short"]), entry: price, sl: price, tp: z.tuple([price, price, price]), exit: z.literal("single").optional(),
  costs: z.object({ feeBps: z.number().min(0), spreadBps: z.number().min(0).nullable(), slippageBps: z.number().min(0) }),
  atr1m: z.number().positive().nullable(), book: bookContext.nullable(),
  // lost at the stop, costs included; a page from before it was kept sends none
  riskUsdt: z.number().positive().optional(),
}).refine(({ side, entry, sl, tp }) => {
  const d = side === "long" ? 1 : -1;
  return d * (entry - sl) > 0 && d * (tp[0] - entry) > 0 && d * (tp[1] - tp[0]) >= 0 && d * (tp[2] - tp[1]) >= 0;
}, "the stop, the entry and the takes are not in their order");
export type NewTrade = z.infer<typeof newTrade>;

/** What the server knew at that moment. */
export interface ServerContext {
  /** Liquidated in the last minute, USDT by side of the position. */
  liquidated1m: { long: number; short: number };
  /** Change of OI over so many minutes, %. */
  oiPct: Record<string, number | null>;
  funding8hPct: number | null;
  /** Accounts long / accounts short. */
  longShort: number | null;
}

/** `be`: at break-even after TP1. */
export type ExitReason = "tp" | "sl" | "be" | "time";
export interface TradeExit { share: number; price: number; ts: number; why: ExitReason }

export interface JournalTrade extends Pick<NewTrade, "symbol" | "side" | "entry" | "sl" | "tp" | "exit" | "costs" | "atr1m" | "riskUsdt"> {
  id: string;
  /** `limit`: the entry of the plan was better than the market. */
  kind: "market" | "limit";
  /** `missed`: the price did not come to the limit order. */
  state: "waiting" | "open" | "closed" | "missed";
  createdTs: number;
  filledTs: number | null;
  closedTs: number | null;
  exits: TradeExit[];
  /** Up to when its prices have been looked at, ms. */
  seenTo: number;
  /** Filled or closed by the candle of the minute it was recorded in, part of which is from before it. */
  uncertain?: true;
  context: { book: BookContext | null; server: ServerContext | null };
  /** Coins for the comparison, chosen when it was recorded. */
  peers: string[];
  /** The mean of the same trade on `n` of them, R before costs; null until their time is over. */
  control: { n: number; gross: number | null } | null;
}

/** A live price (`t` = `end`, no open), or a 1m candle, whose open tells a gap over the stop. */
export interface Bar { t: number; end: number; o: number | null; h: number; l: number; c: number }

const dirOf = ({ side }: Pick<JournalTrade, "side">) => (side === "long" ? 1 : -1);
const parts = ({ exit }: Pick<JournalTrade, "exit">): number[] => (exit === "single" ? [1] : exitSplit.map((pct) => pct / 100));
/** The longest a trade can last after its fill. */
export const maxHoldMs = ({ exit }: Pick<JournalTrade, "exit">): number => (exit === "single" ? manual.single.holdBars : maxPlanBars) * M5_MS;
export const isOver = ({ state }: Pick<JournalTrade, "state">): boolean => state === "closed" || state === "missed";

/** The trade after one more price or candle; the same object when nothing changed. The stop comes first inside a candle. */
export function advance(trade: JournalTrade, bar: Bar): JournalTrade {
  if (isOver(trade) || bar.end < trade.seenTo || (bar.end === trade.seenTo && bar.end > bar.t)) return trade;
  const d = dirOf(trade);
  const [best, worst] = d > 0 ? [bar.h, bar.l] : [bar.l, bar.h];
  const seen = { ...trade, seenTo: bar.end };
  if (trade.state === "waiting") {
    const until = trade.createdTs + CFG.limitHours * 60 * MIN_MS;
    if (bar.t >= until) return { ...seen, state: "missed", closedTs: until };
    // a touch leaves an order in the queue
    if (d * (worst - trade.entry) >= 0) return seen;
    const filled: JournalTrade = { ...seen, state: "open", filledTs: bar.end };
    // the best price of this minute may be from before the fill, the worst one is not
    return d * (worst - trade.sl) <= 0 ? close(filled, trade.sl, bar.end, "sl") : filled;
  }

  const took = trade.exits.length;
  const bars = trade.exit === "single" ? manual.single.holdBars : took > 0 ? maxPlanBars : timeStopBars;
  if (bar.t >= trade.filledTs! + bars * M5_MS) return close(seen, bar.o ?? bar.c, bar.t, "time");
  const stop = took > 0 ? breakEven(trade) : trade.sl;
  if (d * (worst - stop) <= 0) {
    const gap = bar.o !== null && d * (bar.o - stop) < 0;
    return close(seen, gap ? bar.o! : stop, bar.end, took > 0 ? "be" : "sl");
  }
  const shares = parts(trade);
  const exits = [...trade.exits];
  while (exits.length < shares.length && d * (best - trade.tp[exits.length]) >= 0) {
    exits.push({ share: shares[exits.length], price: trade.tp[exits.length], ts: bar.end, why: "tp" });
  }
  if (exits.length === took) return seen;
  return exits.length === shares.length ? { ...seen, exits, state: "closed", closedTs: bar.end } : { ...seen, exits };
}

/** Whatever is left goes at this price. */
function close(trade: JournalTrade, at: number, ts: number, why: ExitReason): JournalTrade {
  const share = parts(trade).slice(trade.exits.length).reduce((sum, x) => sum + x, 0);
  return { ...trade, state: "closed", closedTs: ts, exits: [...trade.exits, { share, price: at, ts, why }] };
}

/** R of a closed trade: after costs as the card counts it (the stop is −1), and of the move alone. */
export function resultOf(trade: JournalTrade): { net: number; gross: number } | null {
  if (trade.state !== "closed") return null;
  const d = dirOf(trade);
  const risk = Math.abs(trade.sl - trade.entry);
  const costs = costShare(trade.costs) * trade.entry;
  const move = trade.exits.reduce((sum, { share, price: at }) => sum + share * d * (at - trade.entry), 0);
  return { net: (move - costs) / (risk + costs), gross: move / risk };
}

export const candleBar = ({ t, o, h, l, c }: Candle): Bar => ({ t, end: t + MIN_MS, o, h, l, c });

/**
 * R before costs of the same trade on another coin: entered at the close of the last minute before the fill, the stop and the takes
 * as many of its average 1m candles away. Null while the trade is not over in these candles, or without an average.
 */
export function peerGross(trade: JournalTrade, candles: readonly Candle[]): number | null {
  const { filledTs, atr1m } = trade;
  if (filledTs === null || !atr1m) return null;
  const from = Math.floor(filledTs / MIN_MS) * MIN_MS;
  const atr = minuteAtr(candles, from);
  const entry = candles.find((k) => k.t === from - MIN_MS)?.c;
  if (!atr || entry === undefined) return null;
  const at = (p: number) => entry + ((p - trade.entry) / atr1m) * atr;
  const [tp1, tp2, tp3] = trade.tp;
  const start: JournalTrade = { ...trade, entry, sl: at(trade.sl), tp: [at(tp1), at(tp2), at(tp3)], state: "open", filledTs: from, closedTs: null, exits: [], seenTo: from };
  return resultOf(candles.filter((k) => k.t >= from).map(candleBar).reduce(advance, start))?.gross ?? null;
}

/** How many candles before the fill `peerGross` needs. */
export const PEER_LEAD_MIN = check.noise.candles + 1;

/** `error`: two standard errors; null with one value. */
export interface Mean { mean: number; error: number | null }
export interface TradeSummary {
  /** Closed trades, and their mean R after costs. */
  n: number;
  net: Mean | null;
  open: number;
  missed: number;
  /** Closed trades that were compared, and how much better they were than the same trade on other coins, R before costs. */
  compared: number;
  edge: Mean | null;
  /** From so many trades on the numbers say something. */
  enough: boolean;
}

export function summaryOf(trades: readonly JournalTrade[]): TradeSummary {
  const closed = trades.flatMap((t) => { const r = resultOf(t); return r ? [{ ...r, control: t.control?.gross ?? null }] : []; });
  const against = closed.flatMap(({ gross, control }) => (control === null ? [] : [gross - control]));
  return {
    n: closed.length, net: meanOf(closed.map((r) => r.net)), compared: against.length, edge: meanOf(against),
    open: trades.filter((t) => !isOver(t)).length, missed: trades.filter((t) => t.state === "missed").length, enough: closed.length >= DEFAULTS.backtest.minEvents,
  };
}

function meanOf(xs: readonly number[]): Mean | null {
  if (xs.length === 0) return null;
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  if (xs.length === 1) return { mean, error: null };
  return { mean, error: 2 * Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1) / xs.length) };
}

/** Answer of `GET /api/trades`; the page trusts its own server. */
export interface TradesResponse { trades: JournalTrade[]; summary: TradeSummary; open: OpenPlan[]; depositUsdt: number }
