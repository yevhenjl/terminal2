import { useEffect, useState } from "react";
import { fetchOpenPlans } from "./client";
import type { OpenPlansResponse } from "./open-risk";

const RELOAD_MS = 10_000;

/**
 * The open plans of «Журнал» and the beta of the symbol: undefined while they load, null when the journal did not answer; asked for
 * again every 10 seconds, and at once when `recorded` changes.
 */
export function useOpenPlans(symbol: string, recorded: boolean): OpenPlansResponse | null | undefined {
  const key = `${symbol}|${recorded}`;
  const [loaded, setLoaded] = useState<{ key: string; answer: OpenPlansResponse | null } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    const load = () => {
      fetchOpenPlans(symbol, request.signal).then((answer) => setLoaded({ key, answer }), () => {
        if (!request.signal.aborted) setLoaded({ key, answer: null });
      });
    };
    load();
    const timer = setInterval(load, RELOAD_MS);
    return () => { request.abort(); clearInterval(timer); };
  }, [key, symbol]);
  return loaded?.key === key ? loaded.answer : undefined;
}
