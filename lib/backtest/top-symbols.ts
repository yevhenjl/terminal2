import { DEFAULTS } from "@/config/defaults";
import { getSymbols, getTickers24h } from "@/lib/server/market-data";

/** «Топ-50 по объёму» (PRD §12.5): the listed symbols with the largest 24h turnover now. */
export async function topSymbols(): Promise<string[]> {
  const [listed, tickers] = await Promise.all([getSymbols(), getTickers24h()]);
  if (!listed.ok) throw new Error(`exchangeInfo answered ${listed.error.status}`);
  if (!tickers.ok) throw new Error(`ticker/24hr answered ${tickers.error.status}`);
  const known = new Set(listed.value.map((s) => s.symbol));
  return tickers.value.filter((t) => known.has(t.symbol))
    .sort((a, b) => b.quoteVolume24h - a.quoteVolume24h || (a.symbol < b.symbol ? -1 : 1))
    .slice(0, DEFAULTS.backtest.topSymbols).map((t) => t.symbol);
}
