import type { OIPoint } from "@/lib/types";

const MIN = 60_000;

/**
 * ΔOI over `minutes` in percent between the newest point and the one that long before it, or null: no points, the newest
 * is older than `maxAgeMin`, or the older one is missing (Binance skips periods without trades). A point at `t` is the
 * value at the close of its period, `t + periodMs`. Shared by the OI fallback and the backtest.
 */
export function oiPointsChangePct(
  points: readonly OIPoint[], minutes: number, { periodMs, nowMs, maxAgeMin }: { periodMs: number; nowMs: number; maxAgeMin: number },
): number | null {
  const last = points.at(-1);
  if (!last || nowMs - (last.t + periodMs) > maxAgeMin * MIN) return null;
  const before = points.find((p) => p.t === last.t - minutes * MIN);
  if (!before || before.oi <= 0) return null;
  return (last.oi / before.oi - 1) * 100;
}
