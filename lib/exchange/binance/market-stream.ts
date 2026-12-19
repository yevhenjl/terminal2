import { z } from "zod";
import { decimal } from "./zod";

/** Stream names on the `/market` route (PRD §2). */
export const aggTradeStreamName = (symbol: string): string => `${symbol.toLowerCase()}@aggTrade`;
export const markPriceStreamName = (symbol: string): string => `${symbol.toLowerCase()}@markPrice@1s`;
export const tickerStreamName = (symbol: string): string => `${symbol.toLowerCase()}@ticker`;

const aggTrade = z.object({
  e: z.literal("aggTrade"), E: z.number().optional(), s: z.string(), p: decimal, T: z.number(),
  // Quantity (RPI trades included, PRD §8), first and last trade id and «buyer was the maker»; optional so a
  // price-only event still moves the price line
  q: decimal.optional(), f: z.number().optional(), l: z.number().optional(), m: z.boolean().optional(),
});
const markPrice = z.object({
  e: z.literal("markPriceUpdate"), s: z.string(), p: decimal, r: decimal, T: z.number(),
});
const ticker = z.object({ e: z.literal("24hrTicker"), s: z.string(), P: decimal });

export type MarketEvent =
  /** `eventTime`: when Binance sent the event (`E`), for the price latency of PRD §15; the trade time when absent. */
  | {
    kind: "aggTrade"; symbol: string; price: number; time: number; eventTime: number;
    /** Size and side for delta (PRD §8): `qty` in coins, `sellerAggressor` = `m`; absent when the event lacks them. */
    trade?: { firstId: number; lastId: number; qty: number; sellerAggressor: boolean };
  }
  | { kind: "markPrice"; symbol: string; markPrice: number; fundingRate: number; nextFundingTime: number }
  | { kind: "ticker"; symbol: string; changePct24h: number };

/** Normalises one aggTrade / markPrice / 24hr ticker event; null for any other message (replies, klines, bad data). */
export function parseMarketEvent(raw: unknown): MarketEvent | null {
  // Combined streams wrap the payload in { stream, data }
  const payload = typeof raw === "object" && raw !== null && "data" in raw ? (raw as { data: unknown }).data : raw;
  const a = aggTrade.safeParse(payload);
  if (a.success) {
    const { s, p, T, E, q, f, l, m } = a.data;
    const trade = q !== undefined && f !== undefined && l !== undefined && m !== undefined
      ? { firstId: f, lastId: l, qty: q, sellerAggressor: m } : undefined;
    return { kind: "aggTrade", symbol: s, price: p, time: T, eventTime: E ?? T, ...(trade ? { trade } : {}) };
  }
  const m = markPrice.safeParse(payload);
  if (m.success) {
    return { kind: "markPrice", symbol: m.data.s, markPrice: m.data.p, fundingRate: m.data.r, nextFundingTime: m.data.T };
  }
  const t = ticker.safeParse(payload);
  if (t.success) return { kind: "ticker", symbol: t.data.s, changePct24h: t.data.P };
  return null;
}
