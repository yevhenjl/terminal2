// ZigZag and Swing Leg (PRD §7 «Якорь По колену»). Pure functions: the Fib grid, anchored VWAP (ticket 19), the
// Reversal Setup (ticket 37) and the backtest share them.

import { atrWilder, type Hlc } from "@/lib/indicators/core";

export interface Pivot {
  /** Index of the pivot candle in the input array. */
  index: number;
  /** Its High for a peak, its Low for a trough. */
  price: number;
  kind: "high" | "low";
  /** Index of the candle whose move away from the pivot by more than θ confirmed it. */
  confirmedAt: number;
}

export interface ZigZag {
  /** Confirmed pivots, oldest first, alternating high / low. They never change when candles are appended. */
  pivots: Pivot[];
  /** The running extreme after the last pivot: a future pivot, not confirmed yet; null before the first one. */
  pending: Omit<Pivot, "confirmedAt"> | null;
}

export interface ZigZagRule {
  /** Reversal threshold θ = atrMult · ATR(atrPeriod) at the current candle (PRD §7: 1.5 · ATR(14)). */
  atrMult: number;
  atrPeriod: number;
}

/**
 * ZigZag over High / Low of closed candles (PRD §7): a peak is confirmed when a later Low is more than θ below it,
 * a trough when a later High is more than θ above it, θ = atrMult · ATR at the candle that confirms. Only candles
 * up to the current one are read (ATR is Wilder's, causal too), so a pivot confirmed once stays where it is when
 * candles are appended. A candle that makes a new extreme is not also checked for the reversal: the order of its
 * High and Low inside the candle is unknown. Nothing is confirmed while ATR warms up.
 */
export function zigzag(candles: readonly Hlc[], rule: ZigZagRule): ZigZag {
  const atr = atrWilder(candles, rule.atrPeriod);
  const pivots: Pivot[] = [];
  // before the first pivot: the highest High and the lowest Low so far (earliest on a tie)
  let hi = -1;
  let lo = -1;
  // after it: the running extreme opposite to the last pivot
  let cand: { index: number; price: number; kind: "high" | "low" } | null = null;
  for (let i = 0; i < candles.length; i++) {
    const { h, l } = candles[i];
    const a = atr[i];
    if (cand === null) {
      if (hi < 0 || h > candles[hi].h) hi = i;
      if (lo < 0 || l < candles[lo].l) lo = i;
      if (a === null) continue;
      const theta = rule.atrMult * a;
      const peak = hi < i && candles[hi].h - l > theta;
      const trough = lo < i && h - candles[lo].l > theta;
      if (!peak && !trough) continue;
      // both: the earlier extreme is the first pivot, the move to the later one is already under way
      const first = peak && (!trough || hi < lo) ? "high" : "low";
      const p = first === "high" ? hi : lo;
      pivots.push({ index: p, price: first === "high" ? candles[p].h : candles[p].l, kind: first, confirmedAt: i });
      cand = extremeAfter(candles, p, i, first === "high" ? "low" : "high");
      continue;
    }
    if (cand.kind === "high" ? h > cand.price : l < cand.price) {
      cand = { index: i, price: cand.kind === "high" ? h : l, kind: cand.kind };
      continue;
    }
    if (a === null) continue;
    const theta = rule.atrMult * a;
    const back = cand.kind === "high" ? cand.price - l : h - cand.price;
    if (back > theta) {
      pivots.push({ ...cand, confirmedAt: i });
      cand = cand.kind === "high" ? { index: i, price: l, kind: "low" } : { index: i, price: h, kind: "high" };
    }
  }
  return { pivots, pending: cand };
}

/** The highest High (lowest Low) of candles (from, to], earliest on a tie. */
function extremeAfter(candles: readonly Hlc[], from: number, to: number, kind: "high" | "low") {
  let best = from + 1;
  for (let j = from + 2; j <= to; j++) {
    if (kind === "high" ? candles[j].h > candles[best].h : candles[j].l < candles[best].l) best = j;
  }
  return { index: best, price: kind === "high" ? candles[best].h : candles[best].l, kind };
}

export interface SwingLeg {
  a: Pivot;
  b: Pivot;
  /** A is a trough and B a peak. */
  up: boolean;
}

export interface SwingLegRule extends ZigZagRule {
  /** A leg shorter than minLegAtr · ATR (ATR at B) is skipped for the one before it (PRD §7: 2). */
  minLegAtr: number;
}

/**
 * The Swing Leg (PRD §7, GLOSSARY): the last completed ZigZag move A → B, both pivots confirmed, at least
 * minLegAtr · ATR long; a shorter one gives way to the one before it, and so on back. Null when no leg qualifies.
 */
export function lastSwingLeg(candles: readonly Hlc[], rule: SwingLegRule, zz: ZigZag = zigzag(candles, rule)): SwingLeg | null {
  const { pivots } = zz;
  if (pivots.length < 2) return null;
  const atr = atrWilder(candles, rule.atrPeriod);
  for (let j = pivots.length - 1; j >= 1; j--) {
    const a = pivots[j - 1];
    const b = pivots[j];
    const atrB = atr[b.index];
    if (atrB !== null && Math.abs(b.price - a.price) >= rule.minLegAtr * atrB) return { a, b, up: b.price > a.price };
  }
  return null;
}
