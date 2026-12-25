import { useEffect, useState } from "react";
import { DEFAULTS } from "@/config/defaults";
import type { Settings } from "@/lib/types";
import { signalHistoriesResponse, type SignalHistories } from "./history";

const RETRY_MS = DEFAULTS.backtest.historyRetrySec * 1000;
const NONE: SignalHistories = { impulse5m: null, breakout15m: null };

/**
 * What the Signals gave in the backtests; undefined while it loads. Asked for again when the page is shown again, because a
 * run is made on another page, and after a failure, which leaves the numbers that are there.
 */
export function useSignalHistory({ takerFeeBps, impulseMode }: Pick<Settings, "takerFeeBps" | "impulseMode">): SignalHistories | undefined {
  const query = new URLSearchParams({ feeBps: String(takerFeeBps), impulseMode }).toString();
  const [loaded, setLoaded] = useState<{ query: string; value: SignalHistories } | null>(null);
  useEffect(() => {
    let request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      request.abort();
      clearTimeout(timer);
      const { signal } = (request = new AbortController());
      try {
        const res = await fetch(`/api/backtest/signals?${query}`, { signal });
        if (!res.ok) throw new Error(`signal history request failed: ${res.status}`);
        const value = signalHistoriesResponse.parse(await res.json());
        if (!signal.aborted) setLoaded({ query, value });
      } catch {
        if (signal.aborted) return;
        setLoaded((now) => (now?.query === query ? now : { query, value: NONE }));
        timer = setTimeout(() => void load(), RETRY_MS);
      }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      request.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [query]);
  return loaded?.query === query ? loaded.value : undefined;
}
