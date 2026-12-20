import type { Candle } from "@/lib/types";

const HOUR_MS = 3_600_000;

/** 1m candles the strip loads per symbol: the forming one and the 60 before it. */
export const CONTEXT_KLINES_LIMIT = 61;

/**
 * The price an hour ago for the context strip's 1h change (PRD §4): the open of the 1m candle that opened 60 minutes
 * before the newest one. Null when the candles do not reach that far back.
 */
export function hourAgoOpen(candles1m: readonly Candle[]): number | null {
  const last = candles1m.at(-1);
  if (!last) return null;
  const ref = candles1m.find((c) => c.t === last.t - HOUR_MS);
  return ref && ref.o > 0 ? ref.o : null;
}

/**
 * The open of the 1m candle in force an hour before `nowMs`, so the 1h change spans 60 minutes at every second, not
 * only right after a reload; the candle 60 minutes before the newest when `nowMs` is past what the candles cover (a
 * replayed recording).
 */
export function hourRefAt(candles1m: readonly Candle[], nowMs: number): number | null {
  const t = Math.floor((nowMs - HOUR_MS) / 60_000) * 60_000;
  const ref = candles1m.find((c) => c.t === t);
  return ref && ref.o > 0 ? ref.o : hourAgoOpen(candles1m);
}

/** `(price / ref − 1) · 100`, null without either. */
export function changePct(price: number | null, ref: number | null): number | null {
  return price === null || ref === null || ref <= 0 ? null : (price / ref - 1) * 100;
}

/** `BTCUSDT` → `BTC`. */
export const baseAsset = (symbol: string): string => symbol.replace(/USDT$|USDC$/, "");
