"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { browserWsManager } from "@/lib/ws/browser-manager";
import { fetchFundingInterval } from "./api-client";
import type { LatencySummary } from "./latency-stats";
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

/** The ticker's price latency (PRD §15), read every `everyMs`: a number for the eye, not a render per trade. */
export function usePriceLatency(ticker: LiveTicker, offsetMs: number, everyMs = 5000): LatencySummary | null {
  const [latency, setLatency] = useState<LatencySummary | null>(null);
  useEffect(() => {
    const read = () => setLatency(ticker.latency(offsetMs));
    const timer = setInterval(read, everyMs);
    return () => {
      clearInterval(timer);
      setLatency(null);
    };
  }, [ticker, offsetMs, everyMs]);
  return latency;
}
