import { DEFAULTS } from "@/config/defaults";
import { parseRateLimits, restLimiter } from "@/lib/exchange/binance/rate-limiter";
import { fetchBinance } from "@/lib/exchange/binance/rest";
import { parseExchangeInfo, type SymbolInfo } from "@/lib/exchange/binance/symbols";

// exchangeInfo changes rarely: keep the parsed universe in memory (PRD §3, cache)
const TTL_MS = DEFAULTS.rest.exchangeInfoCacheMin * 60 * 1000;
let cache: { at: number; symbols: SymbolInfo[] } | null = null;

// Tracer scope: universe with tickSize only; 24h tickers join in ticket 07
export async function GET(request: Request) {
  const wanted = new URL(request.url).searchParams.get("symbol");

  if (!cache || Date.now() - cache.at > TTL_MS) {
    const result = await fetchBinance("/fapi/v1/exchangeInfo", {});
    if (!result.ok) return result.error;
    try {
      const raw: unknown = await result.response.json();
      restLimiter.configure(parseRateLimits(raw)); // the weight limit comes from exchangeInfo (PRD §2)
      cache = { at: Date.now(), symbols: parseExchangeInfo(raw) };
    } catch {
      return Response.json({ error: "unexpected exchangeInfo format from Binance" }, { status: 502 });
    }
  }

  const symbols = wanted ? cache.symbols.filter((s) => s.symbol === wanted) : cache.symbols;
  return Response.json({ symbols });
}
