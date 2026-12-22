// What the chart draws for VWAP (PRD §5): the session line with its bands and the anchored line, laid on the chart's
// bars. Pure: the chart passes the clock in.

import { autoAnchorIndex } from "@/lib/fib/levels";
import { lastSwingLeg, type SwingLegRule } from "@/lib/fib/zigzag";
import { utcDayStart, vwapFrom, vwapOnBars, type VwapBands } from "@/lib/indicators/vwap";
import type { Candle, VwapPoint } from "@/lib/types";

export type VwapLine = { t: number; point: VwapPoint }[];

/** Where the anchored VWAP starts: `manual` (Alt+Shift+click), `leg` (point A of the Swing Leg), or why it is not drawn. */
export type VwapAnchorState = "manual" | "leg" | "noLeg" | "tooOld" | "loading";

/** The session VWAP at the newest 1m candle, with its σ and the minutes it is made of. */
export interface SessionVwap {
  vwap: number;
  sigma: number;
  minutes: number;
}

/** Null while the session line is not drawn. */
export function sessionVwap(model: Pick<VwapModel, "session" | "sessionFrom">, oneMinute: readonly Pick<Candle, "t">[], bands: VwapBands): SessionVwap | null {
  const point = model.session.at(-1)?.point;
  if (!point || oneMinute.length === 0) return null;
  const from = Math.max(model.sessionFrom, oneMinute[0].t);
  return { vwap: point.vwap, sigma: (point.upper1 - point.vwap) / bands[0], minutes: (point.t - from) / 60_000 + 1 };
}

export interface VwapModelInput {
  /** 1m candles of the symbol, ascending. */
  oneMinute: readonly Candle[];
  /** The 1m history holds everything the exchange has (the first page came back short), so a later start is the listing. */
  oneMinuteFromListing: boolean;
  /** The chart's candles of `tfMs`, ascending. */
  bars: readonly Candle[];
  tfMs: number;
  nowMs: number;
  /** The anchor chosen with Alt+Shift+click (a bar's open time), or null for point A of the Swing Leg. */
  manualT: number | null;
  zigzag: SwingLegRule;
  bands: VwapBands;
}

export interface VwapModel {
  sessionFrom: number;
  session: VwapLine;
  anchorT: number | null;
  anchor: VwapAnchorState;
  anchored: VwapLine;
}

/** Point A of the Swing Leg on the closed chart candles (the same leg as the Fib grid's), as the open time of its candle. */
export function swingLegAnchorT(bars: readonly Candle[], tfMs: number, nowMs: number, rule: SwingLegRule): number | null {
  const lastClosed = autoAnchorIndex(bars, tfMs, nowMs, false);
  if (lastClosed < 0) return null;
  const closed = bars.slice(0, lastClosed + 1);
  const leg = lastSwingLeg(closed, rule);
  return leg ? closed[leg.a.index].t : null;
}

/** True when a minute is missing between two 1m candles (a reconnect repair that did not reach back far enough). */
export function hasMinuteGap(candles: readonly Pick<Candle, "t">[]): boolean {
  for (let i = 1; i < candles.length; i++) if (candles[i].t - candles[i - 1].t > 60_000) return true;
  return false;
}

/** True when the 1m candles hold every minute from `fromT` on. */
function covers(input: VwapModelInput, fromT: number): boolean {
  const first = input.oneMinute[0];
  return first !== undefined && (first.t <= fromT || input.oneMinuteFromListing);
}

function lineFrom(input: VwapModelInput, fromT: number): VwapLine {
  const points = vwapFrom(input.oneMinute, fromT, input.bands);
  if (points.length === 0) return [];
  // only bars that end after the first point can carry it
  const times: number[] = [];
  for (const b of input.bars) if (b.t + input.tfMs > points[0].t) times.push(b.t);
  return vwapOnBars(points, times, input.tfMs);
}

export function buildVwapModel(input: VwapModelInput): VwapModel {
  const sessionFrom = utcDayStart(input.nowMs);
  const session = covers(input, sessionFrom) ? lineFrom(input, sessionFrom) : [];
  const anchorT = input.manualT ?? swingLegAnchorT(input.bars, input.tfMs, input.nowMs, input.zigzag);
  // without chart candles there is no leg to look for yet
  const noAnchor: VwapAnchorState = input.bars.length === 0 ? "loading" : "noLeg";
  let anchor: VwapAnchorState = input.manualT !== null ? "manual" : anchorT !== null ? "leg" : noAnchor;
  let anchored: VwapLine = [];
  if (anchorT !== null) {
    if (input.oneMinute.length === 0) anchor = "loading";
    else if (!covers(input, anchorT)) anchor = "tooOld";
    else anchored = lineFrom(input, anchorT);
  }
  return { sessionFrom, session, anchorT, anchor, anchored };
}
