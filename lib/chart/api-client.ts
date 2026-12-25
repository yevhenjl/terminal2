import { z } from "zod";
import { getJson, klinesUrl } from "@/lib/early/early-requests";
import type { OiSource } from "@/lib/exchange/binance/open-interest";
import type { MarginTier } from "@/lib/reversal/trade-check";
import type { Candle, HtfTF, TF } from "@/lib/types";
import type { OiLive, OiPage } from "./oi-feed";

const candle = z.object({
  t: z.number(), o: z.number(), h: z.number(), l: z.number(), c: z.number(), v: z.number(),
  qv: z.number(), takerBuyQv: z.number(), trades: z.number(), closed: z.boolean(),
});
const klinesResponse = z.object({ candles: z.array(candle) });
const symbolsResponse = z.object({
  symbols: z.array(z.object({ symbol: z.string(), tickSize: z.string(), pricePrecision: z.number() })),
});

/** The last `limit` candles, or with `endTime` those that opened at or before it (history paging). */
export async function fetchKlines(
  symbol: string, tf: TF | HtfTF, limit: number, signal?: AbortSignal, endTime?: number,
): Promise<Candle[]> {
  return klinesResponse.parse(await getJson(klinesUrl(symbol, tf, limit, endTime), "klines request failed", signal)).candles;
}

/** tickSize of one symbol as a decimal string, or null when the symbol is not in the universe. */
export async function fetchTickSize(symbol: string, signal?: AbortSignal): Promise<string | null> {
  const res = await fetch(`/api/symbols?${new URLSearchParams({ symbol })}`, { signal });
  if (!res.ok) throw new Error(`symbols request failed: ${res.status}`);
  return symbolsResponse.parse(await res.json()).symbols[0]?.tickSize ?? null;
}

const fundingResponse = z.object({ intervalHours: z.number().positive() });

/** Funding interval of a symbol in hours (`fundingInfo`, cached on the server for 1 h). */
export async function fetchFundingInterval(symbol: string, signal?: AbortSignal): Promise<number> {
  const res = await fetch(`/api/funding?${new URLSearchParams({ symbol })}`, { signal });
  if (!res.ok) throw new Error(`funding request failed: ${res.status}`);
  return fundingResponse.parse(await res.json()).intervalHours;
}

const marginTiersResponse = z.object({
  tiers: z.array(z.object({ maxNotional: z.number(), rate: z.number(), maxLeverage: z.number() })).nullable(),
});

/** Maintenance margin and leverage of a symbol by position size; null when Binance lists none for it. */
export async function fetchMarginTiers(symbol: string, signal?: AbortSignal): Promise<MarginTier[] | null> {
  const res = await fetch(`/api/margin-tiers?${new URLSearchParams({ symbol })}`, { signal });
  if (!res.ok) throw new Error(`margin tiers request failed: ${res.status}`);
  return marginTiersResponse.parse(await res.json()).tiers;
}

const bybitState = z.enum(["ok", "absent", "unavailable"]).optional();
const oiPage = z.object({
  points: z.array(z.object({ t: z.number(), oi: z.number(), oiUsdt: z.number() })),
  bybit: bybitState,
});

/**
 * OI points aligned to the candles of `tf`: the latest page, or with `endTime` the one before it (`/api/oi`).
 * With `source=sum` Bybit's OI is added and `bybit` says whether it could be.
 */
export async function fetchOiHistory(
  symbol: string, tf: TF, signal?: AbortSignal, endTime?: number, source: OiSource = "binance",
): Promise<OiPage> {
  const params = new URLSearchParams({ symbol, tf });
  if (endTime !== undefined) params.set("endTime", String(endTime));
  if (source !== "binance") params.set("source", source);
  const res = await fetch(`/api/oi?${params}`, { signal });
  if (!res.ok) throw new Error(`open interest request failed: ${res.status}`);
  return oiPage.parse(await res.json());
}

const oiLive = z.object({ oi: z.number(), bybit: bybitState });

/** Current open interest of a symbol in coins (`/api/oi/live`); with `source=sum` Binance + Bybit. */
export async function fetchOiLive(symbol: string, signal?: AbortSignal, source: OiSource = "binance"): Promise<OiLive> {
  const params = new URLSearchParams({ symbol });
  if (source !== "binance") params.set("source", source);
  const res = await fetch(`/api/oi/live?${params}`, { signal });
  if (!res.ok) throw new Error(`live open interest request failed: ${res.status}`);
  return oiLive.parse(await res.json());
}
