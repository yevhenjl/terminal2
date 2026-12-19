import { DEFAULTS } from "@/config/defaults";
import { parseRateLimits, restLimiter } from "@/lib/exchange/binance/rate-limiter";
import { fetchBinance } from "@/lib/exchange/binance/rest";
import { parseExchangeInfo, type SymbolInfo } from "@/lib/exchange/binance/symbols";
import { parseTicker24hr, type Ticker24h } from "@/lib/exchange/binance/tickers";
import { TtlCache, type Loaded } from "./ttl-cache";

// `ticker/24hr` without a symbol weighs 40 (Binance weight table)
const TICKERS_24H_WEIGHT = 40;

interface MarketData {
  symbols: TtlCache<SymbolInfo[]>;
  tickers: TtlCache<Ticker24h[]>;
}

// Shared by `/api/symbols` and the screener engine; on globalThis because Next.js can load this
// module twice (instrumentation vs route handlers), which would double every Binance call
const KEY = Symbol.for("scalp-terminal.market-data");
type WithData = typeof globalThis & { [KEY]?: MarketData };

function data(): MarketData {
  const g = globalThis as WithData;
  return (g[KEY] ??= {
    symbols: new TtlCache(DEFAULTS.rest.exchangeInfoCacheMin * 60_000),
    tickers: new TtlCache(DEFAULTS.rest.tickers24hCacheSec * 1000),
  });
}

const unexpected = (what: string) => Response.json({ error: `unexpected ${what} format from Binance` }, { status: 502 });

/** The list of symbols from exchangeInfo (PRD §9), cached 1 h; also teaches the limiter Binance's weight limit. */
export function getSymbols(): Promise<Loaded<SymbolInfo[], Response>> {
  return data().symbols.get(async () => {
    const result = await fetchBinance("/fapi/v1/exchangeInfo", {});
    if (!result.ok) return { ok: false, error: result.error };
    try {
      const raw: unknown = await result.response.json();
      restLimiter.configure(parseRateLimits(raw)); // the weight limit comes from exchangeInfo (PRD §2)
      return { ok: true, value: parseExchangeInfo(raw) };
    } catch {
      return { ok: false, error: unexpected("exchangeInfo") };
    }
  });
}

/** `ticker/24hr` for every symbol, cached 30 s (PRD §9): the list's numbers before the stream catches up. */
export function getTickers24h(): Promise<Loaded<Ticker24h[], Response>> {
  return data().tickers.get(async () => {
    const result = await fetchBinance("/fapi/v1/ticker/24hr", {}, { weight: TICKERS_24H_WEIGHT });
    if (!result.ok) return { ok: false, error: result.error };
    try {
      return { ok: true, value: parseTicker24hr(await result.response.json()) };
    } catch {
      return { ok: false, error: unexpected("ticker/24hr") };
    }
  });
}
