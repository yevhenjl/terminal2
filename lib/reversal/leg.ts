// The strong move behind a Reversal Setup (PRD §10.7 «Событие»): the leg A → B on 5m candles. Pure, shared with the
// backtest.

import { DEFAULTS } from "@/config/defaults";
import { zigzag, type ZigZag } from "@/lib/fib/zigzag";
import { atrWilder } from "@/lib/indicators/core";
import type { Candle, Side } from "@/lib/types";

const CFG = DEFAULTS.reversal;
export const M5_MS = 5 * 60_000;

/** A price on a 5m candle; `t` is the candle's open time. */
export interface Point {
  t: number;
  price: number;
}

export interface Move {
  /** The price rose from A to B; the Setup is then for a short. */
  up: boolean;
  a: Point;
  b: Point;
  /** The leg before it in the same direction, for the Fib 1.414–1.618 zone; null when there is none in the history. */
  prev: { from: Point; to: Point } | null;
}

/** An Impulse of the symbol: its side and when it was raised. */
export interface ImpulseAt {
  side: Side;
  since: number;
}

/** ATR₅ of a Setup: ATR(14) at the newest closed 5m candle; null without enough of them. */
export function atr5(closed: readonly Candle[]): number | null {
  const atr = atrWilder(closed, CFG.leg.atrPeriod).at(-1);
  return atr !== undefined && atr !== null && atr > 0 ? atr : null;
}

/** `x` is beyond `y` in the direction of the move. */
export const beyond = (up: boolean, x: number, y: number): boolean => (up ? x > y : x < y);

/**
 * The newest strong move at `nowMs`: a ZigZag leg of at least 3·ATR₅ within 12 candles, the one still running (its B is
 * the extreme so far), one just before it, or the move of an Impulse. Null when there is none, or its B is older
 * than `leg.freshMin`. `candles`: closed 5m candles and the forming one, ascending.
 *
 * `zz`: the ZigZag of `candles` when it is known already.
 *
 * A leg is not waited to be confirmed: that takes a pullback of 1.5·ATR, and by then the structure is broken and TP1 passed.
 */
export function findMove(
  candles: readonly Candle[], atr: number, impulse: ImpulseAt | null, nowMs: number, zz: ZigZag = zigzag(candles, DEFAULTS.fib.zigzag),
): Move | null {
  const at = (index: number, price: number): Point => ({ t: candles[index].t, price });
  const moves: Move[] = [];
  const { pivots, pending } = zz;
  const ends = pending ? [...pivots, pending] : pivots;
  // the running leg and the two before it: older ones have an older B
  for (let j = ends.length - 1; j >= Math.max(1, ends.length - 3); j--) {
    const [a, end] = [ends[j - 1], ends[j]];
    const up = end.kind === "high";
    const b = furthest(candles, up, a.price, end);
    if (b.index - a.index > CFG.leg.maxBars || Math.abs(b.price - a.price) < CFG.leg.minAtr * atr) continue;
    moves.push({ up, a: at(a.index, a.price), b: at(b.index, b.price), prev: legBefore(zz, candles, up, candles[a.index].t) });
  }
  const run = impulse && impulseMove(candles, impulse);
  if (run) moves.push({ ...run, prev: legBefore(zz, candles, run.up, run.a.t) });
  const fresh = moves.filter((m) => nowMs - (m.b.t + M5_MS) < CFG.leg.freshMin * 60_000);
  // the newest B; a ZigZag leg before the Impulse on a tie: the chart's anchors stand on it
  return fresh.reduce<Move | null>((best, m) => (best === null || m.b.t > best.b.t ? m : best), null);
}

/** The end of a leg, moved on to a later extreme beyond it: a pullback that held above A did not end the move. */
function furthest(candles: readonly Candle[], up: boolean, a: number, end: { index: number; price: number }): { index: number; price: number } {
  let b = end;
  for (let i = end.index + 1; i < candles.length; i++) {
    const { h, l } = candles[i];
    if (beyond(!up, up ? l : h, a)) break;
    if (beyond(up, up ? h : l, b.price)) b = { index: i, price: up ? h : l };
  }
  return b;
}

/**
 * The legs of one direction for a manual plan, newest first: the ZigZag's, the one still running too, each with its B at
 * the furthest price since. No matter how strong or how old: the trader has chosen the trade.
 */
export function recentLegs(candles: readonly Candle[], up: boolean): Pick<Move, "a" | "b">[] {
  const { pivots, pending } = zigzag(candles, DEFAULTS.fib.zigzag);
  const ends = pending ? [...pivots, pending] : pivots;
  const out: Pick<Move, "a" | "b">[] = [];
  for (let j = ends.length - 1; j >= 1; j--) {
    if ((ends[j].kind === "high") !== up) continue;
    const { index, price } = ends[j - 1];
    const b = furthest(candles, up, price, ends[j]);
    out.push({ a: { t: candles[index].t, price }, b: { t: candles[b.index].t, price: b.price } });
  }
  return out;
}

/** The last leg in the same direction that ended at or before `t`. */
function legBefore({ pivots }: ZigZag, candles: readonly Candle[], up: boolean, t: number): Move["prev"] {
  for (let j = pivots.length - 1; j >= 1; j--) {
    const [from, to] = [pivots[j - 1], pivots[j]];
    if ((to.kind === "high") !== up || candles[to.index].t > t) continue;
    return { from: { t: candles[from.index].t, price: from.price }, to: { t: candles[to.index].t, price: to.price } };
  }
  return null;
}

/** B: the extreme since the window the Impulse was seen in; A: the opposite extreme of the 12 candles up to B. */
function impulseMove(candles: readonly Candle[], { side, since }: ImpulseAt): Pick<Move, "up" | "a" | "b"> | null {
  const up = side === "long";
  const from = Math.floor((since - DEFAULTS.screener.impulse.windowSec * 1000) / M5_MS) * M5_MS;
  const extreme = (k: Candle, high: boolean) => (high ? k.h : k.l);
  let b = -1;
  for (let i = 0; i < candles.length; i++) {
    if (candles[i].t >= from && (b < 0 || beyond(up, extreme(candles[i], up), extreme(candles[b], up)))) b = i;
  }
  if (b < 0) return null;
  let a = b;
  for (let i = b - 1; i >= Math.max(0, b - CFG.leg.maxBars); i--) if (beyond(!up, extreme(candles[i], !up), extreme(candles[a], !up))) a = i;
  return { up, a: { t: candles[a].t, price: extreme(candles[a], !up) }, b: { t: candles[b].t, price: extreme(candles[b], up) } };
}
