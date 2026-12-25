import type { ITimeScaleApi, Logical, Time } from "lightweight-charts";

/** The newest candle of the chart: open time and length, ms. */
export interface TimeAnchor { t: number; tfMs: number }

/**
 * Where any moment stands on the time axis, px, and back. Counted from the newest candle, so it also holds for moments
 * older than the candles that are loaded. Null while the chart has none.
 */
export function timeOnAxis(scale: ITimeScaleApi<Time>, anchor: TimeAnchor | null): { x: (t: number) => number; t: (x: number) => number } | null {
  const index = anchor && scale.timeToIndex((anchor.t / 1000) as Time, true);
  if (!anchor || index === null) return null;
  const x0 = scale.logicalToCoordinate(Number(index) as Logical);
  const before = scale.logicalToCoordinate((index - 1) as Logical);
  if (x0 === null || before === null || x0 <= before) return null;
  const msPerPx = anchor.tfMs / (x0 - before);
  return { x: (t) => x0 + (t - anchor.t) / msPerPx, t: (x) => anchor.t + (x - x0) * msPerPx };
}
