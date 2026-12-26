import { z } from "zod";
import { DAY_MS } from "./series";

const BASE = "https://api.coingecko.com/api/v3";
const TIMEOUT_MS = 20_000;
const PER_PAGE = 200;

const coins = z.array(z.object({ id: z.string(), symbol: z.string() }));
const markets = z.array(z.object({ id: z.string(), current_price: z.number().nullable(), total_volume: z.number().nullable() }));
const point = z.tuple([z.number(), z.number().nullable()]);
const chart = z.object({ prices: z.array(point), market_caps: z.array(point) });

export interface CoinMarket { id: string; price: number; volume: number }
export interface DailySupply { firstDay: number; supply: number[] }

export class CoinGeckoError extends Error {
  constructor(readonly status: number) {
    super(`CoinGecko answered ${status}`);
  }
}

/**
 * What «Пампы» needs from CoinGecko. The key goes in a header, never in the address, and a malformed one is refused here: `fetch`
 * would put it into the text of its error.
 */
export class CoinGecko {
  constructor(private readonly key: string, private readonly fetcher: typeof fetch = fetch) {
    if (!/^[\w-]+$/.test(key)) throw new Error("COINGECKO_API_KEY has characters that no key has");
  }

  private async get(path: string): Promise<unknown> {
    const res = await this.fetcher(`${BASE}${path}`, { headers: { "x-cg-demo-api-key": this.key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new CoinGeckoError(res.status);
    return res.json();
  }

  /** Every coin's id by ticker, upper-case: many coins share one. */
  async idsByTicker(): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    for (const { id, symbol } of coins.parse(await this.get("/coins/list"))) {
      const ticker = symbol.toUpperCase();
      out.set(ticker, [...(out.get(ticker) ?? []), id]);
    }
    return out;
  }

  static readonly perPage = PER_PAGE;

  /** Price and 24h volume of at most `perPage` coins. */
  async markets(ids: readonly string[]): Promise<CoinMarket[]> {
    const query = new URLSearchParams({ vs_currency: "usd", per_page: String(PER_PAGE), ids: ids.join(",") });
    return markets.parse(await this.get(`/coins/markets?${query}`))
      .flatMap((c) => (c.current_price ? [{ id: c.id, price: c.current_price, volume: c.total_volume ?? 0 }] : []));
  }

  /** The circulating supply of a year by UTC day: market cap / price. */
  async dailySupply(id: string): Promise<DailySupply> {
    const { prices, market_caps } = chart.parse(await this.get(`/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=365&interval=daily`));
    const day = (t: number) => Math.round(t / DAY_MS);
    const price = new Map(prices.map(([t, p]) => [day(t), p]));
    const byDay = new Map<number, number>();
    for (const [t, cap] of market_caps) {
      const p = price.get(day(t));
      if (cap && p) byDay.set(day(t), cap / p);
    }
    if (byDay.size === 0) return { firstDay: 0, supply: [] };
    const days = [...byDay.keys()];
    const firstDay = Math.min(...days);
    return { firstDay, supply: Array.from({ length: Math.max(...days) - firstDay + 1 }, (_, i) => byDay.get(firstDay + i) ?? NaN) };
  }
}
