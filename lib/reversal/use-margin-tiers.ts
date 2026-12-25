import { useEffect, useState } from "react";
import { DEFAULTS } from "@/config/defaults";
import { fetchMarginTiers } from "@/lib/chart/api-client";
import type { MarginTier } from "./trade-check";

const RETRY_MS = DEFAULTS.reversal.check.margin.retrySec * 1000;

/** Margin tiers of the symbol: undefined while they load, null when there are none; asked for again after a failure. */
export function useMarginTiers(symbol: string): readonly MarginTier[] | null | undefined {
  const [loaded, setLoaded] = useState<{ symbol: string; tiers: readonly MarginTier[] | null } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      fetchMarginTiers(symbol, request.signal).then((tiers) => setLoaded({ symbol, tiers }), () => {
        if (request.signal.aborted) return;
        setLoaded({ symbol, tiers: null });
        timer = setTimeout(load, RETRY_MS);
      });
    };
    load();
    return () => { request.abort(); clearTimeout(timer); };
  }, [symbol]);
  return loaded?.symbol === symbol ? loaded.tiers : undefined;
}
