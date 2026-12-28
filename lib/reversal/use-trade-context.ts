import { useEffect, useMemo, useState } from "react";
import { DEFAULTS } from "@/config/defaults";
import { fetchKlines } from "@/lib/chart/api-client";
import { HTF_MS } from "@/lib/levels/period";
import { placeInRange, trendSide, type TrendContext } from "@/lib/levels/structure";
import type { Candle, Side } from "@/lib/types";
import { worstMinute } from "./trade-check";

const { historyBars: BARS, rangeBars: RANGE } = DEFAULTS.levels.structure;
const RETRY_MS = DEFAULTS.reversal.check.margin.retrySec * 1000;
const MINUTES = DEFAULTS.reversal.check.jump.candles;
const HOUR_MS = 3_600_000;

/** What the candles that had closed by the entry say; one that closed later is not read. */
export function contextAt({ h1, h4, d1 }: Record<"h1" | "h4" | "d1", readonly Candle[]>, t: number, price: number): TrendContext {
  const closed = (candles: readonly Candle[], ms: number) => candles.filter((c) => c.t + ms <= t);
  return { d1: trendSide(closed(d1, HTF_MS["1d"])), h4: trendSide(closed(h4, HTF_MS["4h"])), place: placeInRange(closed(h1, HOUR_MS), price) };
}

type Load<T> = (symbol: string, entryT: number, signal: AbortSignal) => Promise<T>;

// the last candle of each may still be open at the entry
const loadContext: Load<Parameters<typeof contextAt>[0]> = async (symbol, entryT, signal) => {
  const [h1, h4, d1] = await Promise.all([
    fetchKlines(symbol, "1h", RANGE + 1, signal, entryT), fetchKlines(symbol, "4h", BARS["4h"], signal, entryT),
    fetchKlines(symbol, "1d", BARS["1d"], signal, entryT),
  ]);
  return { h1, h4, d1 };
};
const loadMinutes: Load<readonly Candle[]> = (symbol, entryT, signal) => fetchKlines(symbol, "1m", MINUTES + 1, signal, entryT);

/** Candles up to an entry: undefined while loading, null when they did not load; asked for again then. `load` stays the same function. */
function useCandlesBefore<T>(load: Load<T>, symbol: string, entryT: number): T | null | undefined {
  const key = `${symbol}|${entryT}`;
  const [loaded, setLoaded] = useState<{ key: string; candles: T | null } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      load(symbol, entryT, request.signal).then((candles) => setLoaded({ key, candles }), () => {
        if (request.signal.aborted) return;
        setLoaded({ key, candles: null });
        timer = setTimeout(ask, RETRY_MS);
      });
    };
    ask();
    return () => { request.abort(); clearTimeout(timer); };
  }, [load, key, symbol, entryT]);
  return loaded?.key === key ? loaded.candles : undefined;
}

/** The side of 1d and 4h and the place in the range at an entry; undefined while loading, null without candles. */
export function useTradeContext(symbol: string, entryT: number, entry: number): TrendContext | null | undefined {
  const candles = useCandlesBefore(loadContext, symbol, entryT);
  return useMemo(() => candles && contextAt(candles, entryT, entry), [candles, entryT, entry]);
}

/** `worstMinute` of the coin at an entry; undefined while loading, null without a whole day of candles. */
export function useWorstMinute(symbol: string, entryT: number, side: Side): number | null | undefined {
  const minutes = useCandlesBefore(loadMinutes, symbol, entryT);
  return useMemo(() => minutes && worstMinute(minutes, entryT, side), [minutes, entryT, side]);
}
