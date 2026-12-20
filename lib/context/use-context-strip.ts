"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { DEFAULTS } from "@/config/defaults";
import { fetchKlines } from "@/lib/chart/api-client";
import { useServerStream } from "@/lib/stream/use-server-stream";
import type { Candle } from "@/lib/types";
import { CONTEXT_KLINES_LIMIT, changePct, hourRefAt } from "./context-strip";

export interface ContextRow {
  symbol: string;
  price: number | null;
  change5mPct: number | null;
  change1hPct: number | null;
}

/**
 * Rows of the header context strip (PRD §4): price and 5m change from the server's once-a-second `tickers` (the same
 * numbers as the asset list), the 1h change against the open of the 1m candle in force an hour ago (the last 61 reloaded once a minute).
 */
export function useContextStrip(symbols: readonly string[] = DEFAULTS.context.symbols): ContextRow[] {
  const { assets } = useServerStream();
  const rows = useSyncExternalStore(assets.subscribe, assets.getRows, assets.getRows);
  const [minutes, setMinutes] = useState<Record<string, Candle[]>>({});
  const key = symbols.join(",");

  useEffect(() => {
    const list = key.split(",");
    const controller = new AbortController();
    const load = () => {
      for (const symbol of list) {
        fetchKlines(symbol, "1m", CONTEXT_KLINES_LIMIT, controller.signal)
          .then((candles) => setMinutes((prev) => ({ ...prev, [symbol]: candles })))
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

  // read when the tickers re-render the strip (once a second), so the reference moves with the clock
  // eslint-disable-next-line react-hooks/purity -- the clock is the point: the window ends now
  const now = Date.now();
  return symbols.map((symbol) => {
    const row = rows.find((r) => r.symbol === symbol);
    const price = row?.last ?? null;
    return { symbol, price, change5mPct: row?.change5mPct ?? null, change1hPct: changePct(price, minutes[symbol] ? hourRefAt(minutes[symbol], now) : null) };
  });
}
