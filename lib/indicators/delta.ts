// Delta and CVD of PRD §8: pure functions on candles, shared by the chart and the Hints (H15).

import type { Candle } from "@/lib/types";

const DAY_MS = 86_400_000;

/**
 * Taker delta of a candle in USDT (PRD §8): `Δ = 2·takerBuyQuote − quoteVolume`, i.e. aggressive buys minus
 * aggressive sells. Closed candles carry REST fields 7 and 10, the forming one the stream's `q` and `Q`.
 */
export const candleDelta = (c: Pick<Candle, "qv" | "takerBuyQv">): number => 2 * c.takerBuyQv - c.qv;

/**
 * Where CVD starts from zero (PRD §8, setting `cvdAnchor`):
 * - `{ from: i0 }` — the candle with index `i0` (the first visible one); candles before it have no value;
 * - `"utcDay"` — every 00:00 UTC: the sum restarts with the first candle of each UTC day.
 */
export type CvdAnchor = { from: number } | "utcDay";

/**
 * Cumulative delta `CVD_t = Σ_{i=i0..t} Δ_i` (PRD §8), so the anchor candle itself carries its own Δ.
 * `null` where the line is not drawn (before the anchor).
 */
export function cvd(candles: readonly Candle[], anchor: CvdAnchor): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let sum = 0;
  let day = Number.NaN;
  const start = anchor === "utcDay" ? 0 : Math.max(0, anchor.from);
  for (let i = start; i < candles.length; i++) {
    if (anchor === "utcDay") {
      const d = Math.floor(candles[i].t / DAY_MS);
      if (d !== day) { day = d; sum = 0; }
    }
    sum += candleDelta(candles[i]);
    out[i] = sum;
  }
  return out;
}

/**
 * Divergence of price and CVD at the newest candle (H15): `high` = its High is above every other of the window while the
 * CVD at its close is not, `low` = its Low is below every other while the CVD is not. Null for neither, and for a
 * candle that does both.
 */
export function cvdDivergence(candles: readonly Candle[]): "high" | "low" | null {
  const last = candles.at(-1);
  if (!last || candles.length < 2) return null;
  const flow = cvd(candles, { from: 0 }) as number[];
  const cvdNow = flow.pop()!;
  const others = candles.slice(0, -1);
  const high = others.every((c) => last.h > c.h) && !flow.every((v) => cvdNow > v);
  const low = others.every((c) => last.l < c.l) && !flow.every((v) => cvdNow < v);
  return high === low ? null : high ? "high" : "low";
}
