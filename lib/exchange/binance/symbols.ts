import { z } from "zod";

const exchangeInfo = z.object({
  symbols: z.array(
    z.object({
      symbol: z.string(),
      baseAsset: z.string(),
      contractType: z.string(),
      status: z.string(),
      quoteAsset: z.string(),
      pricePrecision: z.number().int(),
      // listing time, ms (PRD §10.1: the Universe wants ≥ 3 days of history)
      onboardDate: z.number().optional(),
      filters: z.array(z.object({ filterType: z.string() }).loose()),
    }),
  ),
});

export interface SymbolInfo {
  symbol: string; baseAsset: string; tickSize: string; pricePrecision: number;
  /** Listing time in ms from exchangeInfo; undefined when Binance does not send it. */
  onboardDate?: number;
}

/** Base assets that are themselves stablecoins: a stablecoin-vs-USDT perpetual never moves (PRD §9). */
const STABLECOIN_BASES: ReadonlySet<string> = new Set([
  "USDC", "FDUSD", "TUSD", "BUSD", "USDP", "DAI", "USDE", "USD1", "USDS", "PYUSD", "RLUSD", "USDD", "GUSD",
  "EUR", "AEUR", "EURI",
]);

/**
 * Tradable universe from exchangeInfo (PRD §2): strictly `PERPETUAL` (TradFi perpetuals are
 * `TRADIFI_PERPETUAL`), quote USDT, status TRADING, base asset not a stablecoin (PRD §9). `tickSize` stays a string to keep its decimals.
 */
export function parseExchangeInfo(raw: unknown): SymbolInfo[] {
  const out: SymbolInfo[] = [];
  for (const s of exchangeInfo.parse(raw).symbols) {
    if (s.contractType !== "PERPETUAL" || s.quoteAsset !== "USDT" || s.status !== "TRADING") continue;
    if (STABLECOIN_BASES.has(s.baseAsset)) continue;
    const price = s.filters.find((f) => f.filterType === "PRICE_FILTER");
    const tickSize = z.string().safeParse(price?.tickSize);
    if (!tickSize.success) continue;
    out.push({
      symbol: s.symbol, baseAsset: s.baseAsset, tickSize: tickSize.data, pricePrecision: s.pricePrecision,
      ...(s.onboardDate !== undefined && { onboardDate: s.onboardDate }),
    });
  }
  return out;
}
