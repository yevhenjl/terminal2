import { z } from "zod";

const exchangeInfo = z.object({
  symbols: z.array(
    z.object({
      symbol: z.string(),
      contractType: z.string(),
      status: z.string(),
      quoteAsset: z.string(),
      pricePrecision: z.number().int(),
      filters: z.array(z.object({ filterType: z.string() }).loose()),
    }),
  ),
});

export interface SymbolInfo { symbol: string; tickSize: string; pricePrecision: number; }

/**
 * Tradable universe from exchangeInfo (PRD §2): strictly `PERPETUAL` (TradFi perpetuals are
 * `TRADIFI_PERPETUAL`), quote USDT, status TRADING. `tickSize` stays a string to keep its decimals.
 */
export function parseExchangeInfo(raw: unknown): SymbolInfo[] {
  const out: SymbolInfo[] = [];
  for (const s of exchangeInfo.parse(raw).symbols) {
    if (s.contractType !== "PERPETUAL" || s.quoteAsset !== "USDT" || s.status !== "TRADING") continue;
    const price = s.filters.find((f) => f.filterType === "PRICE_FILTER");
    const tickSize = z.string().safeParse(price?.tickSize);
    if (!tickSize.success) continue;
    out.push({ symbol: s.symbol, tickSize: tickSize.data, pricePrecision: s.pricePrecision });
  }
  return out;
}
