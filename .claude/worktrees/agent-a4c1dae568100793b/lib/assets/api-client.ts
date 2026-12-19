import { z } from "zod";
import { precisionFromTickSize } from "@/lib/chart/price-format";
import type { TickerRow } from "@/lib/screener/events";

const listResponse = z.object({
  symbols: z.array(z.object({ symbol: z.string(), tickSize: z.string() })),
  tickers: z.array(z.object({ symbol: z.string(), last: z.number(), change24hPct: z.number(), quoteVolume24h: z.number() })).default([]),
});

export interface AssetListData {
  /** Price decimals per symbol, from its tickSize. */
  precision: Record<string, number>;
  /** Start-up rows (24h numbers, no 5m change) shown until the stream delivers its snapshot. */
  seed: TickerRow[];
}

/** `GET /api/symbols`: the list of symbols with its tickSizes and the 24h numbers (PRD §9). */
export async function fetchAssetList(signal?: AbortSignal): Promise<AssetListData> {
  const res = await fetch("/api/symbols", { signal });
  if (!res.ok) throw new Error(`symbols request failed: ${res.status}`);
  const body = listResponse.parse(await res.json());
  const precision: Record<string, number> = {};
  for (const s of body.symbols) precision[s.symbol] = precisionFromTickSize(s.tickSize);
  const seed = body.tickers.map((t) => ({
    symbol: t.symbol, last: t.last, change5mPct: null, change24hPct: t.change24hPct, quoteVolume24h: t.quoteVolume24h,
  }));
  return { precision, seed };
}
