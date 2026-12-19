"use client";

import { useEffect, useState } from "react";
import { DEFAULTS } from "@/config/defaults";
import { ClockSync, type ClockState } from "@/lib/clock/clock-sync";
import { fetchExchangeTime, fetchHealth, type HealthSummary } from "./health-client";

const HEALTH_POLL_MS = 5000;

/** Polls `/api/health`; null until the first answer (or while the server is unreachable). */
export function useHealth(): HealthSummary | null {
  const [health, setHealth] = useState<HealthSummary | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetchHealth(controller.signal).then(setHealth, () => {
        // Unreachable or malformed: keep showing the last known state, the next poll retries
      });
    void load();
    const timer = setInterval(load, HEALTH_POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);
  return health;
}

/** The browser's clock offset against the exchange, measured at start and every 10 minutes (PRD §2). */
export function useBrowserClock(): ClockState | null {
  const [state, setState] = useState<ClockState | null>(null);
  useEffect(() => {
    const clock = new ClockSync({ fetchTime: fetchExchangeTime });
    const refresh = () => clock.sync().then(() => setState(clock.state()));
    void refresh();
    const timer = setInterval(refresh, DEFAULTS.rest.clockSyncMin * 60_000);
    return () => clearInterval(timer);
  }, []);
  return state;
}
