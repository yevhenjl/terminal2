"use client";

import { useEffect, useState } from "react";
import type { BacktestReport, BacktestTrade } from "@/lib/types";
import { fetchReport, fetchTrades, watchRun } from "./client";

// A server that does not answer is asked again after this long
const RETRY_MS = 3000;

export interface RunState {
  runId: string;
  /** Undefined while it loads, null when the server does not know the run. */
  result: BacktestReport | null | undefined;
  /** 0…1 of a run that is going. */
  progress: number;
  /** Why it could not be loaded; it is tried again. */
  error: string | null;
}

/** A run followed to its end: its progress while it goes, then its report. */
export function useRun(runId: string | null): RunState | null {
  const [state, setState] = useState<RunState | null>(null);
  useEffect(() => {
    if (runId === null) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unwatch = () => {};
    const again = () => {
      unwatch();
      clearTimeout(timer);
      timer = setTimeout(load, RETRY_MS);
    };
    async function load() {
      try {
        const result = await fetchReport(runId!, abort.signal);
        if (abort.signal.aborted) return;
        setState({ runId: runId!, result, progress: result?.progress ?? 0, error: null });
        if (result?.status !== "running" && result?.status !== "queued") return;
        unwatch = watchRun(runId!, ({ status, progress }) => {
          if (status !== "done" && status !== "error") return setState((prev) => prev && { ...prev, progress });
          void load();
        }, again);
      } catch (error) {
        if (abort.signal.aborted) return;
        setState({ runId: runId!, result: undefined, progress: 0, error: error instanceof Error ? error.message : String(error) });
        again();
      }
    }
    void load();
    return () => {
      abort.abort();
      clearTimeout(timer);
      unwatch();
    };
  }, [runId]);
  // right after a switch the state is still the previous run's
  return state?.runId === runId ? state : null;
}

/** The trades of these events of a run that is over; `trades` is null while they load. A failed load is tried again. */
export function useTrades(runId: string, events: readonly string[]): { trades: BacktestTrade[] | null; error: string | null } {
  const key = JSON.stringify([runId, events]);
  const [state, setState] = useState<{ key: string; trades: BacktestTrade[] | null; error: string | null } | null>(null);
  useEffect(() => {
    const [run, wanted] = JSON.parse(key) as [string, string[]];
    if (wanted.length === 0) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      fetchTrades(run, wanted, abort.signal).then((trades) => setState({ key, trades, error: null }), (error: unknown) => {
        if (abort.signal.aborted) return;
        setState({ key, trades: null, error: error instanceof Error ? error.message : String(error) });
        timer = setTimeout(load, RETRY_MS);
      });
    };
    load();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [key]);
  if (events.length === 0) return { trades: [], error: null };
  return state?.key === key ? state : { trades: null, error: null };
}
