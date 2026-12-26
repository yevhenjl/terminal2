import { useEffect, useMemo, useState } from "react";
import { DEFAULTS } from "@/config/defaults";
import { fetchKlines } from "@/lib/chart/api-client";
import { HTF_MS } from "@/lib/levels/period";
import { placeInRange, trendSide, type TrendContext } from "@/lib/levels/structure";
import type { Candle } from "@/lib/types";

const { historyBars: BARS, rangeBars: RANGE } = DEFAULTS.levels.structure;
const RETRY_MS = DEFAULTS.reversal.check.margin.retrySec * 1000;
const HOUR_MS = 3_600_000;

/** What the candles that had closed by the entry say; one that closed later is not read. */
export function contextAt({ h1, h4, d1 }: Record<"h1" | "h4" | "d1", readonly Candle[]>, t: number, price: number): TrendContext {
  const closed = (candles: readonly Candle[], ms: number) => candles.filter((c) => c.t + ms <= t);
  return { d1: trendSide(closed(d1, HTF_MS["1d"])), h4: trendSide(closed(h4, HTF_MS["4h"])), place: placeInRange(closed(h1, HOUR_MS), price) };
}

/** The side of 1d and 4h and the place in the range at an entry: undefined while loading, null when the candles did not load; asked for again then. */
export function useTradeContext(symbol: string, entryT: number, entry: number): TrendContext | null | undefined {
  const key = `${symbol}|${entryT}`;
  const [loaded, setLoaded] = useState<{ key: string; candles: Parameters<typeof contextAt>[0] | null } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      // the last one may still be open at the entry
      Promise.all([
        fetchKlines(symbol, "1h", RANGE + 1, request.signal, entryT), fetchKlines(symbol, "4h", BARS["4h"], request.signal, entryT),
        fetchKlines(symbol, "1d", BARS["1d"], request.signal, entryT),
      ]).then(([h1, h4, d1]) => setLoaded({ key, candles: { h1, h4, d1 } }), () => {
        if (request.signal.aborted) return;
        setLoaded({ key, candles: null });
        timer = setTimeout(load, RETRY_MS);
      });
    };
    load();
    return () => { request.abort(); clearTimeout(timer); };
  }, [key, symbol, entryT]);
  const candles = loaded?.key === key ? loaded.candles : undefined;
  return useMemo(() => candles && contextAt(candles, entryT, entry), [candles, entryT, entry]);
}
