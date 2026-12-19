import { z } from "zod";
import type { Candle, TF } from "@/lib/types";

const candle = z.object({
  t: z.number(), o: z.number(), h: z.number(), l: z.number(), c: z.number(), v: z.number(),
  qv: z.number(), takerBuyQv: z.number(), trades: z.number(), closed: z.boolean(),
});
const klinesResponse = z.object({ candles: z.array(candle) });
const symbolsResponse = z.object({
  symbols: z.array(z.object({ symbol: z.string(), tickSize: z.string(), pricePrecision: z.number() })),
});

export async function fetchKlines(symbol: string, tf: TF, limit: number, signal?: AbortSignal): Promise<Candle[]> {
  const res = await fetch(`/api/klines?${new URLSearchParams({ symbol, tf, limit: String(limit) })}`, { signal });
  if (!res.ok) throw new Error(`klines request failed: ${res.status}`);
  return klinesResponse.parse(await res.json()).candles;
}

/** tickSize of one symbol as a decimal string, or null when the symbol is not in the universe. */
export async function fetchTickSize(symbol: string, signal?: AbortSignal): Promise<string | null> {
  const res = await fetch(`/api/symbols?${new URLSearchParams({ symbol })}`, { signal });
  if (!res.ok) throw new Error(`symbols request failed: ${res.status}`);
  return symbolsResponse.parse(await res.json()).symbols[0]?.tickSize ?? null;
}
