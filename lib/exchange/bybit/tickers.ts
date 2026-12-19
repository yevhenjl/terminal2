import { z } from "zod";

/** Open interest of one Bybit contract as the `tickers` stream last told it (Bybit's own quantity units). */
export interface BybitOi {
  /** Contracts in Bybit's units (`1000PEPE` lots for 1000PEPEUSDT). */
  oi: number;
  /** USDT value as Bybit computes it. */
  oiValue: number;
  /** Exchange time of the message that last changed it, ms. */
  ts: number;
  /** Local time of the last frame of the symbol, OI in it or not: shows the subscription is alive. */
  seenAt: number;
}

const decimalString = z.string().transform(Number).pipe(z.number().finite());

const tickerFrame = z.object({
  topic: z.string().startsWith("tickers."),
  type: z.enum(["snapshot", "delta"]),
  ts: z.number(),
  data: z.object({
    symbol: z.string(),
    openInterest: decimalString.optional(),
    openInterestValue: decimalString.optional(),
  }).loose(),
});

/**
 * Applies Bybit `tickers.{symbol}` frames (PRD §2): a `snapshot` sets the state, a `delta` changes only the
 * fields it carries (a missing field means unchanged). A delta before any snapshot of its symbol is dropped,
 * so a half-known value is never reported. Frames that are not tickers (replies, other topics) are ignored.
 */
export class BybitTickerStore {
  private readonly bySymbol = new Map<string, BybitOi>();

  /** Returns the symbol whose OI changed, or null. `now` is the local receive time. */
  apply(message: unknown, now = Date.now()): string | null {
    const parsed = tickerFrame.safeParse(message);
    if (!parsed.success) return null;
    const { type, ts, data } = parsed.data;
    const known = this.bySymbol.get(data.symbol);
    if (type === "snapshot") {
      if (data.openInterest === undefined || data.openInterestValue === undefined) return null;
      this.bySymbol.set(data.symbol, { oi: data.openInterest, oiValue: data.openInterestValue, ts, seenAt: now });
      return data.symbol;
    }
    if (!known) return null;
    if (data.openInterest === undefined && data.openInterestValue === undefined) {
      known.seenAt = now; // a price-only delta still proves the subscription is alive
      return null;
    }
    this.bySymbol.set(data.symbol, {
      oi: data.openInterest ?? known.oi,
      oiValue: data.openInterestValue ?? known.oiValue,
      ts,
      seenAt: now,
    });
    return data.symbol;
  }

  get(symbol: string): BybitOi | null {
    return this.bySymbol.get(symbol) ?? null;
  }

  /** Forget everything: after a reconnect Bybit sends fresh snapshots. */
  clear(): void {
    this.bySymbol.clear();
  }
}
