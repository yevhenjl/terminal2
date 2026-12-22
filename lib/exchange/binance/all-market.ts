import { z } from "zod";
import { decimal } from "./zod";

// All-market streams of the Scalp Rating (PRD §2, §10.6): `!bookTicker` on `/public` (one event per symbol, about
// every 5 s) and `!markPrice@arr@1s` on `/market` (an array of every symbol once a second).

export const ALL_BOOK_TICKER = "!bookTicker";
export const ALL_MARK_PRICE = "!markPrice@arr@1s";
/** One symbol's best bid / ask in real time, on `/public` as well; the event is the one of `!bookTicker`. */
export const bookTickerStreamName = (symbol: string): string => `${symbol.toLowerCase()}@bookTicker`;

const bookTicker = z.object({ e: z.literal("bookTicker"), s: z.string(), b: decimal, a: decimal });

/** Best bid / ask of one symbol from a `!bookTicker` or `<symbol>@bookTicker` event; null for any other message or a crossed / empty book. */
export function parseBookTicker(raw: unknown): { symbol: string; bid: number; ask: number } | null {
  const parsed = bookTicker.safeParse(raw);
  if (!parsed.success) return null;
  const { s, b, a } = parsed.data;
  if (!(b > 0) || !(a >= b)) return null;
  return { symbol: s, bid: b, ask: a };
}

/** Spread in basis points of the mid price. */
export const spreadBps = (bid: number, ask: number): number => ((ask - bid) / ((ask + bid) / 2)) * 10_000;

const markPrice = z.object({ e: z.literal("markPriceUpdate"), s: z.string(), r: decimal, T: z.number() });

export interface FundingUpdate {
  symbol: string;
  /** Funding rate of the symbol's own interval, as a fraction (0.0001 = 0.01 %). */
  rate: number;
  /** Next funding time, ms. */
  nextFundingTime: number;
}

/** One `!markPrice@arr@1s` frame; null when the message is not an array. A bad entry is skipped alone. */
export function parseMarkPriceArr(raw: unknown): FundingUpdate[] | null {
  if (!Array.isArray(raw)) return null;
  const out: FundingUpdate[] = [];
  for (const item of raw) {
    const parsed = markPrice.safeParse(item);
    if (parsed.success) out.push({ symbol: parsed.data.s, rate: parsed.data.r, nextFundingTime: parsed.data.T });
  }
  return out;
}
