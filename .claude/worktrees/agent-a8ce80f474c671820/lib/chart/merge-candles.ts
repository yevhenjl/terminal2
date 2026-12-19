import type { Candle } from "@/lib/types";

/**
 * Buffer-then-merge by openTime (PRD §5, «Загрузка и обновление», step 3).
 * WebSocket data overwrites REST for the same candle, so a candle that closed while the
 * history request was in flight is not lost. One exception: a closed REST candle is never
 * replaced by an unclosed event (it can only be an older snapshot of the same candle).
 */
export function mergeHistoryWithBuffer(history: Candle[], buffered: Candle[]): Candle[] {
  const firstT = history.length > 0 ? history[0].t : -Infinity;
  const byT = new Map<number, Candle>();
  for (const c of history) byT.set(c.t, c);
  for (const live of buffered) {
    if (live.t < firstT) continue;
    const known = byT.get(live.t);
    if (known?.closed && !live.closed) continue;
    byT.set(live.t, live);
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

/** Applies one live candle to an ascending series: replace by openTime, or append. */
export function upsertCandle(series: Candle[], candle: Candle): Candle[] {
  const last = series[series.length - 1];
  if (!last || candle.t > last.t) return [...series, candle];
  const i = series.findIndex((c) => c.t === candle.t);
  if (i === -1) return series;
  const next = series.slice();
  next[i] = candle;
  return next;
}

/**
 * Gap repair after a reconnect (PRD §5 step 6): `recent` is the last candles from REST, `buffered`
 * the events that arrived while that request was in flight. Candles of `series` outside the
 * reloaded window stay; a closed candle is never replaced by an unclosed one.
 */
export function mergeRepair(series: Candle[], recent: Candle[], buffered: Candle[]): Candle[] {
  const byT = new Map<number, Candle>();
  for (const c of series) byT.set(c.t, c);
  for (const c of mergeHistoryWithBuffer(recent, buffered)) {
    if (byT.get(c.t)?.closed && !c.closed) continue;
    byT.set(c.t, c);
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}
