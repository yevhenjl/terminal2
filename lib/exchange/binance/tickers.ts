import { z } from "zod";
import { decimal } from "./zod";

/** One symbol of an `!miniTicker@arr` frame: the rolling 24h window's open, extremes, close and turnover (PRD §2). */
export interface MiniTicker {
  symbol: string;
  last: number;
  open24h: number;
  high24h: number;
  low24h: number;
  quoteVolume24h: number;
  /** Event time (`E`), ms: a frame can come seconds after it. */
  ts: number;
}

const miniTicker = z.object({
  e: z.literal("24hrMiniTicker"),
  E: z.number(),
  s: z.string(),
  c: decimal,
  o: decimal,
  h: decimal,
  l: decimal,
  q: decimal,
});

/**
 * Normalises one `!miniTicker@arr` message: an array with the symbols that changed in the last
 * second. Null for any other message (command reply, other stream); an entry that fails validation
 * is skipped so one bad symbol never blanks the rest.
 */
export function parseMiniTickerFrame(raw: unknown): MiniTicker[] | null {
  if (!Array.isArray(raw)) return null;
  const out: MiniTicker[] = [];
  for (const item of raw) {
    const parsed = miniTicker.safeParse(item);
    if (!parsed.success) continue;
    const { E, s, c, o, h, l, q } = parsed.data;
    out.push({ symbol: s, last: c, open24h: o, high24h: h, low24h: l, quoteVolume24h: q, ts: E });
  }
  return out;
}

export interface Ticker24h {
  symbol: string;
  last: number;
  change24hPct: number;
  high24h: number;
  low24h: number;
  quoteVolume24h: number;
}

const ticker24hr = z.array(
  z.object({
    symbol: z.string(), lastPrice: decimal, priceChangePercent: decimal, highPrice: decimal, lowPrice: decimal, quoteVolume: decimal,
  }),
);

/** `GET /fapi/v1/ticker/24hr` without a symbol: the start-up numbers of the asset list (PRD §9). */
export function parseTicker24hr(raw: unknown): Ticker24h[] {
  return ticker24hr
    .parse(raw)
    .map((t) => ({
      symbol: t.symbol, last: t.lastPrice, change24hPct: t.priceChangePercent, high24h: t.highPrice, low24h: t.lowPrice,
      quoteVolume24h: t.quoteVolume,
    }));
}
