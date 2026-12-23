"use client";

import { useEffect, useRef, useState } from "react";
import { fetchResult, watchRun, type BacktestResult } from "./client";

// A server that does not answer is asked again after this long
const RETRY_MS = 3000;

export interface RunState {
  runId: string;
  /** Undefined while it loads, null when the server does not know the run. */
  result: BacktestResult | null | undefined;
  /** 0…1 of a run that is going. */
  progress: number;
  /** Why it could not be loaded; it is tried again. */
  error: string | null;
}

/** A run followed to its end: its progress while it goes, then its report and trades. `onOver` is called when it ends here. */
export function useRun(runId: string | null, onOver: () => void): RunState | null {
  const [state, setState] = useState<RunState | null>(null);
  const over = useRef(onOver);
  useEffect(() => { over.current = onOver; });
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
        const result = await fetchResult(runId!, abort.signal);
        if (abort.signal.aborted) return;
        setState({ runId: runId!, result, progress: result?.progress ?? 0, error: null });
        if (result?.status !== "running" && result?.status !== "queued") return;
        unwatch = watchRun(runId!, ({ status, progress }) => {
          if (status !== "done" && status !== "error") return setState((prev) => prev && { ...prev, progress });
          over.current();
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
