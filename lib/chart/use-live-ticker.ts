"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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

/**
 * The ticker's price latency (PRD §15), read every `everyMs`: a number for the eye, not a render per trade.
 * The clock offset is read at each tick, so a clock re-sync does not restart the reading. Off with FIXTURES=1:
 * the recorded event times are days old there.
 */
export function usePriceLatency(ticker: LiveTicker, offsetMs: number, everyMs = 5000): LatencySummary | null {
  const [latency, setLatency] = useState<{ ticker: LiveTicker; value: LatencySummary | null } | null>(null);
  const offset = useRef(offsetMs);
  useEffect(() => {
    offset.current = offsetMs;
  }, [offsetMs]);
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_FIXTURES === "1") return;
    const timer = setInterval(() => setLatency({ ticker, value: ticker.latency(offset.current) }), everyMs);
    return () => clearInterval(timer);
  }, [ticker, everyMs]);
  // a reading of the previous symbol's ticker is not shown for the new one
  return latency?.ticker === ticker ? latency.value : null;
}
