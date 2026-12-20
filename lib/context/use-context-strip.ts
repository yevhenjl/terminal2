"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { DEFAULTS } from "@/config/defaults";
import { fetchKlines } from "@/lib/chart/api-client";
import { useServerStream } from "@/lib/stream/use-server-stream";
import { CONTEXT_KLINES_LIMIT, changePct, hourAgoOpen } from "./context-strip";

export interface ContextRow {
  symbol: string;
  price: number | null;
  change5mPct: number | null;
  change1hPct: number | null;
}

/**
 * Rows of the header context strip (PRD §4): price and 5m change from the server's once-a-second `tickers` (the same
 * numbers as the asset list), the 1h change against the open of the 1m candle an hour back, reloaded once a minute.
 */
export function useContextStrip(symbols: readonly string[] = DEFAULTS.context.symbols): ContextRow[] {
  const { assets } = useServerStream();
  const rows = useSyncExternalStore(assets.subscribe, assets.getRows, assets.getRows);
  const [hourRefs, setHourRefs] = useState<Record<string, number | null>>({});
  const key = symbols.join(",");

  useEffect(() => {
    const list = key.split(",");
    const controller = new AbortController();
    const load = () => {
      for (const symbol of list) {
        fetchKlines(symbol, "1m", CONTEXT_KLINES_LIMIT, controller.signal)
          .then((candles) => setHourRefs((prev) => ({ ...prev, [symbol]: hourAgoOpen(candles) })))
          .catch((error: unknown) => {
            // the 1h change stays as it was («—» at first); the next minute tries again
            if (!controller.signal.aborted) console.warn(`context strip: 1m klines of ${symbol} unavailable:`, error);
          });
      }
    };
    load();
    const timer = setInterval(load, DEFAULTS.context.hourRefreshSec * 1000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [key]);

  return symbols.map((symbol) => {
    const row = rows.find((r) => r.symbol === symbol);
    const price = row?.last ?? null;
    return { symbol, price, change5mPct: row?.change5mPct ?? null, change1hPct: changePct(price, hourRefs[symbol] ?? null) };
  });
}
