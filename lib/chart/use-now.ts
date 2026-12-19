"use client";

import { useSyncExternalStore } from "react";

/** Wall-clock time floored to `intervalMs`, ticking on that interval; 0 on the server (no `Date.now()` during prerender). */
export function useNow(intervalMs = 1000): number {
  const subscribe = (onChange: () => void) => {
    const timer = setInterval(onChange, intervalMs);
    return () => clearInterval(timer);
  };
  return useSyncExternalStore(
    subscribe,
    () => Math.floor(Date.now() / intervalMs) * intervalMs,
    () => 0,
  );
}
