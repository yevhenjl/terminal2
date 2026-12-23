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
 * candles are appended. The guarantee is append-only: the ATR seed and the first pivot depend on where the input
 * starts, so prepending older history may move the oldest pivots (the recent ones re-sync within a few legs). A candle that makes a new extreme is not also checked for the reversal: the order of its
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
      const pivotAt = (index: number, kind: "high" | "low"): Pivot =>
        ({ index, price: kind === "high" ? candles[index].h : candles[index].l, kind, confirmedAt: i });
      if (peak && trough) {
        // both extremes are already left by more than θ: both are pivots, the earlier first
        const [first, second] = hi < lo ? [pivotAt(hi, "high"), pivotAt(lo, "low")] : [pivotAt(lo, "low"), pivotAt(hi, "high")];
        pivots.push(first, second);
        cand = extremeAfter(candles, second.index, i, second.kind === "high" ? "low" : "high");
        continue;
      }
      const first = pivotAt(peak ? hi : lo, peak ? "high" : "low");
      pivots.push(first);
      cand = extremeAfter(candles, first.index, i, first.kind === "high" ? "low" : "high");
      continue;
    }
    const next = follow(cand, i, h, l, a, rule);
    if (next.confirmed) pivots.push(next.confirmed);
    cand = next.pending;
  }
  return { pivots, pending: cand };
}

type Extreme = NonNullable<ZigZag["pending"]>;

/** The running extreme after one more candle: moved on by it, confirmed as a pivot by it, or as it was. */
function follow(cand: Extreme, i: number, h: number, l: number, atr: number | null, rule: ZigZagRule): { pending: Extreme; confirmed: Pivot | null } {
  const up = cand.kind === "high";
  if (up ? h > cand.price : l < cand.price) return { pending: { index: i, price: up ? h : l, kind: cand.kind }, confirmed: null };
  if (atr === null || (up ? cand.price - l : h - cand.price) <= rule.atrMult * atr) return { pending: cand, confirmed: null };
  return { pending: up ? { index: i, price: l, kind: "low" } : { index: i, price: h, kind: "high" }, confirmed: { ...cand, confirmedAt: i } };
}

/**
 * The ZigZag of `candles` when that of all but the last one (`zz`) and their last ATR (`atr`) are known: the same as reading
 * them all again, which the backtest cannot afford for every price of the forming candle.
 */
export function zigzagWith(zz: ZigZag, atr: number | null, candles: readonly Hlc[], rule: ZigZagRule): ZigZag {
  const i = candles.length - 1;
  if (zz.pending === null || atr === null) return zigzag(candles, rule);
  const { h, l } = candles[i];
  const before = candles[i - 1].c;
  const now = ((rule.atrPeriod - 1) * atr + Math.max(h - l, Math.abs(h - before), Math.abs(l - before))) / rule.atrPeriod;
  const { pending, confirmed } = follow(zz.pending, i, h, l, now, rule);
  return { pivots: confirmed ? [...zz.pivots, confirmed] : zz.pivots, pending };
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
  /** A last leg shorter than minLegAtr · ATR (ATR at B) gives way to the one before it (PRD §7: 2). */
  minLegAtr: number;
}

/**
 * The Swing Leg (PRD §7, GLOSSARY): the last completed ZigZag move A → B, both pivots confirmed, at least
 * minLegAtr · ATR long; a shorter one gives way to the one before it. Null when neither qualifies.
 */
export function lastSwingLeg(candles: readonly Hlc[], rule: SwingLegRule, zz: ZigZag = zigzag(candles, rule)): SwingLeg | null {
  const { pivots } = zz;
  if (pivots.length < 2) return null;
  const atr = atrWilder(candles, rule.atrPeriod);
  // PRD §7 item 2: the last leg, or else the one before it; nothing older (it would be far off-screen)
  for (let j = pivots.length - 1; j >= Math.max(1, pivots.length - 2); j--) {
    const a = pivots[j - 1];
    const b = pivots[j];
    const atrB = atr[b.index];
    if (atrB !== null && Math.abs(b.price - a.price) >= rule.minLegAtr * atrB) return { a, b, up: b.price > a.price };
  }
  return null;
}
