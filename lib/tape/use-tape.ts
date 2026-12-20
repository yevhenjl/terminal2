"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { LiveTicker } from "@/lib/chart/live-ticker";
import { TapeStore, type TapeSnapshot } from "./tape-store";

/** One tape per shown symbol, fed by its ticker's aggTrades; a new symbol starts an empty tape. */
export function useTapeStore(ticker: LiveTicker, symbol: string): TapeStore {
  const store = useMemo(() => new TapeStore(symbol, ticker), [ticker, symbol]);
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  return store;
}

export function useTapeSnapshot(store: TapeStore): TapeSnapshot {
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
