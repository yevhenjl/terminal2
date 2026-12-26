import type { Candle } from "@/lib/types";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** Hourly candles on an even grid from `t0`; an hour without trades is NaN in the prices and 0 in `q` (quote turnover). */
export interface HourSeries {
  t0: number;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  q: Float64Array;
}

export function emptySeries(t0: number, hours: number): HourSeries {
  const nan = () => new Float64Array(hours).fill(NaN);
  return { t0, o: nan(), h: nan(), l: nan(), c: nan(), q: new Float64Array(hours) };
}

/** Joins the hours into candles of `tfMs` (a divisor or multiple of a day, on the UTC grid); a candle still open at `until` is left out. */
export function joinHours(s: HourSeries, tfMs: number, until: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < s.c.length; i++) {
    if (!Number.isFinite(s.c[i])) continue;
    const t = Math.floor((s.t0 + i * HOUR_MS) / tfMs) * tfMs;
    if (t + tfMs > until) break;
    const last = out.at(-1);
    if (last?.t === t) {
      last.h = Math.max(last.h, s.h[i]);
      last.l = Math.min(last.l, s.l[i]);
      last.c = s.c[i];
      last.qv += s.q[i];
    } else {
      out.push({ t, o: s.o[i], h: s.h[i], l: s.l[i], c: s.c[i], v: 0, qv: s.q[i], takerBuyQv: 0, trades: 0, closed: true });
    }
  }
  return out;
}
