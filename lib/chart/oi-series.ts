import type { LineData, UTCTimestamp, WhitespaceData } from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import type { OIPoint } from "@/lib/types";
import type { VolumeUnit } from "./volume-series";

/** Same two units as volume: USDT or coins. */
export type OiUnit = VolumeUnit;

const valueOf = (p: OIPoint, unit: OiUnit) => (unit === "usdt" ? p.oiUsdt : p.oi);
const seconds = (t: number) => (t / 1000) as UTCTimestamp;

/**
 * Line data of the OI pane. A period Binance skipped (no trades) becomes one whitespace point, so the
 * line breaks there instead of being interpolated (PRD §8). `stepMs` is the series' own period, 5m on the
 * 1m chart; live points, which are closer together, never create a gap. Binance publishes the newest period
 * late, so one missing period before the newest (live) point is no gap either.
 */
export function buildOiSeries(
  points: OIPoint[], unit: OiUnit, stepMs: number,
): (LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] {
  const data: (LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] = [];
  points.forEach((p, i) => {
    const allowed = i === points.length - 1 ? 2 * stepMs : stepMs;
    if (i > 0 && p.t - points[i - 1].t > allowed) data.push({ time: seconds(points[i - 1].t + stepMs) });
    data.push({ time: seconds(p.t), value: valueOf(p, unit) });
  });
  return data;
}

/** The value in force at `t` on a stepped series: the latest point at or before it, unless a gap lies in between. */
function valueAt(points: OIPoint[], t: number, unit: OiUnit, stepMs: number): number | null {
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].t > t) continue;
    return t - points[i].t < stepMs ? valueOf(points[i], unit) : null;
  }
  return null;
}

export type OiDeltas = Record<(typeof DEFAULTS.oi.deltaCandles)[number], number | null>;

/**
 * Legend deltas (PRD §8): percent change of the newest OI against the value N chart candles earlier,
 * for N in `oi.deltaCandles`. Null where history does not reach back or the candle falls in a gap.
 */
export function oiDeltas(points: OIPoint[], unit: OiUnit, candleMs: number, stepMs: number): OiDeltas {
  const result = Object.fromEntries(DEFAULTS.oi.deltaCandles.map((n) => [n, null])) as OiDeltas;
  const last = points.at(-1);
  if (!last) return result;
  const now = valueOf(last, unit);
  for (const n of DEFAULTS.oi.deltaCandles) {
    const before = valueAt(points, last.t - n * candleMs, unit, stepMs);
    result[n] = before === null || before === 0 ? null : (now / before - 1) * 100;
  }
  return result;
}

/** 5 096 511 756 → «5.10B»; used on the OI axis and in the legend. */
export function formatCompact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(2)}K`;
  return String(Number(value.toFixed(2)));
}
