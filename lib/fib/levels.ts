// Fib grid over one candle (PRD §7). Pure functions: the chart, the coming hints (H08) and the backtest share them.

import { atrWilder } from "@/lib/indicators/core";
import { precisionFromTickSize } from "@/lib/chart/price-format";
import type { Candle, Settings } from "@/lib/types";
import { lastSwingLeg, type SwingLeg, type SwingLegRule } from "./zigzag";

export type FibOrientation = Settings["fibOrientation"];
export type FibAnchorMode = Settings["fibAnchor"];

export interface FibLevel {
  k: number;
  /** Price of the level, rounded to the tickSize. */
  price: number;
}

export interface FibRange {
  high: number;
  low: number;
  /** The move went up (a green candle, or A below B for a Swing Leg). */
  up: boolean;
}

/** Rounds a price to the nearest multiple of `tickSize`, without float tails (0.1 + 0.2 → 0.3). */
export function roundToTick(price: number, tickSize: number | string): number {
  const tick = Number(tickSize);
  return Number((Math.round(price / tick) * tick).toFixed(precisionFromTickSize(tickSize)));
}

/**
 * Prices of the levels `ks` (PRD §7 «Формулы»). Extension («Продолжение»): levels above 1 lie in the direction of
 * the move, P_bull(k) = Low + R·k, P_bear(k) = High − R·k. Retracement («Откат») mirrors that: P_bull(k) = High − R·k,
 * so 1.414 and 1.618 lie below the Low of a green candle.
 */
export function fibLevels(range: FibRange, orientation: FibOrientation, ks: readonly number[], tickSize: number | string): FibLevel[] {
  const r = range.high - range.low;
  const fromLow = range.up === (orientation === "extension");
  return ks.map((k) => ({ k, price: roundToTick(fromLow ? range.low + r * k : range.high - r * k, tickSize) }));
}

/** Direction of a candle: a doji (close = open) counts as up. */
export const candleRange = (c: Pick<Candle, "o" | "h" | "l" | "c">): FibRange => ({ high: c.h, low: c.l, up: c.c >= c.o });

/**
 * Index of the candle the auto grid stands on (PRD §7): the last closed one, or with `forming` the newest one.
 * A candle is closed when the exchange said so, when a newer one exists, or when its time is over (`nowMs`).
 * −1 when there is none.
 */
export function autoAnchorIndex(candles: readonly Pick<Candle, "t" | "closed">[], tfMs: number, nowMs: number, forming: boolean): number {
  const last = candles.length - 1;
  if (last < 0 || forming) return last;
  const { closed, t } = candles[last];
  return closed || nowMs >= t + tfMs ? last : last - 1;
}

export interface DojiRule {
  /** R below this share of ATR(atrPeriod) is too small (PRD §7: 0.15). */
  atrFrac: number;
  atrPeriod: number;
  /** R below this many ticks is too small (PRD §7: 3). */
  minTicks: number;
  /** How far back to look for an adequate candle. */
  maxLookback: number;
}

/**
 * The doji fallback (PRD §7 «Крайние случаи»): from `index` back, the first candle whose range is at least
 * `atrFrac`·ATR (ATR at that candle; skipped while ATR is warming up) and at least `minTicks` ticks.
 * `fallback` is true when it is not `index` itself. When none is adequate within the look-back, `index` stays.
 */
export function adequateAnchor(
  candles: readonly Candle[], index: number, tickSize: number | string, rule: DojiRule,
): { index: number; fallback: boolean } {
  if (index < 0) return { index, fallback: false };
  const tick = Number(tickSize);
  const atr = atrWilder(candles.slice(0, index + 1), rule.atrPeriod);
  const stop = Math.max(0, index - rule.maxLookback);
  for (let i = index; i >= stop; i--) {
    const r = candles[i].h - candles[i].l;
    const a = atr[i];
    // a half tick of slack: the difference of two prices on the tick grid is not exact in floats
    if (r >= rule.minTicks * tick - tick / 2 && (a === null || r >= rule.atrFrac * a)) return { index: i, fallback: i !== index };
  }
  return { index, fallback: false };
}

/** Price range the grid needs on screen under autoscale (PRD §7): every level up to 1.618, the anchor range included. */
export function autoscaleRange(levels: readonly FibLevel[], upTo: number): { minValue: number; maxValue: number } | null {
  const prices = levels.filter((l) => l.k <= upTo).map((l) => l.price);
  if (prices.length === 0) return null;
  return { minValue: Math.min(...prices), maxValue: Math.max(...prices) };
}

/** True when `price` lies inside the zone between the two levels (edges included). */
export function inZone(price: number, a: number, b: number): boolean {
  return price >= Math.min(a, b) && price <= Math.max(a, b);
}

export interface FibGridInput {
  orientation: FibOrientation;
  /** «Свеча» or «Колено» (PRD §7, setting `fibAnchor`, key `Z`). */
  anchorMode: FibAnchorMode;
  /** The forming candle instead of the last closed one (setting «Текущая (формирующаяся) свеча»). */
  forming: boolean;
  /** Open time (ms) of a candle picked by `Alt+click`, or null for the auto anchor. */
  manualT: number | null;
  tickSize: number | string;
  tfMs: number;
  nowMs: number;
  ks: readonly number[];
  doji: DojiRule;
  zigzag: SwingLegRule;
}

export interface FibGridModel {
  /** The anchor candle: the candle itself, or point B of the Swing Leg. */
  index: number;
  candle: Candle;
  levels: FibLevel[];
  /**
   * How the anchor was chosen: the auto candle, the auto candle past a doji, `Alt+click`, the Swing Leg, or the
   * auto candle because no Swing Leg was found in «Колено» mode.
   */
  anchor: "auto" | "fallback" | "manual" | "leg" | "noLeg";
  /** The Swing Leg in «Колено» mode, indices into the candles. */
  leg: SwingLeg | null;
}

/** Levels over a Swing Leg (PRD §7 item 3): the candle formulas with Low / High replaced by A / B. */
export const legRange = (leg: SwingLeg): FibRange => ({
  high: Math.max(leg.a.price, leg.b.price), low: Math.min(leg.a.price, leg.b.price), up: leg.up,
});

/**
 * The grid the chart shows (PRD §7): a manual anchor when that candle is loaded; in «Колено» mode the last Swing Leg
 * of the closed candles (the forming one never counts); otherwise the auto candle (the last closed or the forming
 * one) moved back past a doji, which «Колено» mode also falls back to while no leg is found. Null without candles.
 */
export function buildFibGrid(candles: readonly Candle[], input: FibGridInput): FibGridModel | null {
  const manual = input.manualT === null ? -1 : candles.findIndex((c) => c.t === input.manualT);
  if (manual < 0 && input.anchorMode === "swingLeg") {
    const lastClosed = autoAnchorIndex(candles, input.tfMs, input.nowMs, false);
    const leg = lastClosed < 0 ? null : lastSwingLeg(candles.slice(0, lastClosed + 1), input.zigzag);
    if (leg) {
      const candle = candles[leg.b.index];
      return {
        index: leg.b.index, candle, anchor: "leg", leg,
        levels: fibLevels(legRange(leg), input.orientation, input.ks, input.tickSize),
      };
    }
  }
  let index: number;
  let anchor: FibGridModel["anchor"];
  if (manual >= 0) {
    index = manual;
    anchor = "manual";
  } else {
    const auto = adequateAnchor(candles, autoAnchorIndex(candles, input.tfMs, input.nowMs, input.forming), input.tickSize, input.doji);
    index = auto.index;
    anchor = input.anchorMode === "swingLeg" ? "noLeg" : auto.fallback ? "fallback" : "auto";
  }
  if (index < 0) return null;
  const candle = candles[index];
  return { index, candle, anchor, leg: null, levels: fibLevels(candleRange(candle), input.orientation, input.ks, input.tickSize) };
}
