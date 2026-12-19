"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { browserWsManager } from "@/lib/ws/browser-manager";
import { fetchFundingInterval } from "./api-client";
import { LiveTicker, type TickerSnapshot } from "./live-ticker";

/** One `LiveTicker` per symbol on the browser's shared socket; subscribes on mount, unsubscribes on unmount or symbol change. */
export function useLiveTicker(symbol: string): LiveTicker {
  const ticker = useMemo(
    () => new LiveTicker({
      symbol,
      stream: browserWsManager(),
      fetchFundingInterval: () => fetchFundingInterval(symbol),
    }),
    [symbol],
  );
  useEffect(() => {
    ticker.start();
    return () => ticker.stop();
  }, [ticker]);
  return ticker;
}

export function useTickerSnapshot(ticker: LiveTicker): TickerSnapshot {
  return useSyncExternalStore(ticker.subscribe, ticker.snapshot, ticker.snapshot);
}
