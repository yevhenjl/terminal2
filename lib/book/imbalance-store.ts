import { useSyncExternalStore } from "react";

/** «Дисбаланс стакана» of the chart's symbol (PRD §6) as the top bar shows it, or null while the strip is off. */
export interface ImbalanceReadout {
  symbol: string;
  bands: { pct: number; value: number | null; partial: boolean }[];
}

let current: ImbalanceReadout | null = null;
const listeners = new Set<() => void>();

/**
 * Set by the chart with every book frame (≤ 5 a second); only the top-bar readout re-renders, and only when the
 * rounded values changed.
 */
export function setImbalance(next: ImbalanceReadout | null): void {
  const key = (r: ImbalanceReadout | null) =>
    r ? `${r.symbol}|${r.bands.map((b) => `${b.value === null ? "" : b.value.toFixed(2)}:${b.partial}`).join(",")}` : "";
  if (key(next) === key(current)) return;
  current = next;
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useImbalance(): ImbalanceReadout | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}
