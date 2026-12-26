"use client";

import { useEffect, useState } from "react";
import { pumpList, type PumpList } from "./events";

const POLL_MS = 60_000;

/** The list is made once an hour; what the last look brought is shown at once when the tab is opened again. */
let lastSeen: PumpList | null = null;

/** «Пампы» while the calling component is mounted: null before the first answer, `failed` when the last request got none. */
export function usePumps(): { list: PumpList | null; failed: boolean } {
  const [state, setState] = useState<{ list: PumpList | null; failed: boolean }>({ list: lastSeen, failed: false });
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await fetch("/api/pumps", { signal: controller.signal, cache: "no-store" });
        if (!res.ok) throw new Error(`pumps request failed: ${res.status}`);
        lastSeen = pumpList.parse(await res.json());
        if (!controller.signal.aborted) setState({ list: lastSeen, failed: false });
      } catch {
        if (!controller.signal.aborted) setState((now) => ({ ...now, failed: true }));
      }
    };
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);
  return state;
}
