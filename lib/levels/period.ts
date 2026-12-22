// Layer 1 of the higher-timeframe levels (PRD §5 «Уровни старшего таймфрейма»): High / Low / Open / middle / Close of
// the period and the approximated naked POC. Pure functions over plain candle arrays, shared with the backtest; they
// never read the clock or the config.

import { atrWilder } from "@/lib/indicators/core";
import type { Candle, HtfTF, TF } from "@/lib/types";

/** The higher timeframes in the order of the header switch and of `L`. */
export const HTF_TIMEFRAMES = ["4h", "1d", "1w"] as const satisfies readonly HtfTF[];

/** Short names of the higher timeframes. */
export const HTF_LABEL: Record<HtfTF, string> = { "4h": "4ч", "1d": "1д", "1w": "1н" };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const HTF_MS: Record<HtfTF, number> = { "4h": 4 * HOUR, "1d": DAY, "1w": 7 * DAY };
// 1970-01-01 was a Thursday: Binance weeks open on Monday 00:00 UTC, 4 days after the epoch
const WEEK_ORIGIN = 4 * DAY;

/** Open time of the period that holds `t`: UTC 4h (00, 04, 08…), UTC day, week from Monday 00:00 UTC. */
export function periodStart(htf: HtfTF, t: number): number {
  const ms = HTF_MS[htf];
  const origin = htf === "1w" ? WEEK_ORIGIN : 0;
  return Math.floor((t - origin) / ms) * ms + origin;
}

/** The lower timeframe the POC is approximated from: 5m for 4h and 1d, 1h for 1w. */
export const pocSourceTf = (htf: HtfTF): TF => (htf === "1w" ? "1h" : "5m");

/** Labels of Layer 1 (PRD §5 table). */
export type PeriodLevelKind = "PH" | "PL" | "O" | "PM" | "POC" | "PC";

export interface PeriodLevels {
  /** Open time of the last closed period and of the current one. */
  prevT: number;
  curT: number;
  ph: number;
  pl: number;
  pc: number;
  /** (PH + PL) / 2. */
  pm: number;
  /** Open of the current period; the previous close until its first candle arrives. */
  o: number;
  /** ATR(14) of the higher timeframe at the last closed period (fewer candles: over what there is); null with none. */
  atr: number | null;
  /** High / Low of the current period so far, null before its first candle. */
  cur: { h: number; l: number } | null;
}

/**
 * The period levels at `nowMs` from candles of `htf` (ascending, REST plus the live stream). The previous period is the
 * candle opening one period before the current one; null when it is missing (a symbol listed this period).
 */
export function periodLevels(candles: readonly Candle[], htf: HtfTF, nowMs: number, atrPeriod = 14): PeriodLevels | null {
  const curT = periodStart(htf, nowMs);
  const prevT = periodStart(htf, curT - 1);
  const prevIndex = findIndex(candles, prevT);
  if (prevIndex < 0) return null;
  const prev = candles[prevIndex];
  const cur = candles[prevIndex + 1]?.t === curT ? candles[prevIndex + 1] : null;
  const history = candles.slice(0, prevIndex + 1);
  const n = Math.min(atrPeriod, history.length);
  const atr = atrWilder(history, n).at(-1) ?? null;
  return {
    prevT, curT, ph: prev.h, pl: prev.l, pc: prev.c, pm: (prev.h + prev.l) / 2, o: cur?.o ?? prev.c, atr,
    cur: cur ? { h: cur.h, l: cur.l } : null,
  };
}

function findIndex(candles: readonly Candle[], t: number): number {
  for (let i = candles.length - 1; i >= 0; i--) {
    if (candles[i].t === t) return i;
    if (candles[i].t < t) return -1;
  }
  return -1;
}

/** Bins above this many widen, so a tiny ATR against a wide period cannot allocate millions of them. */
const MAX_BINS = 2000;

/**
 * Approximate POC of a period (PRD §5): the volume of every lower-TF candle opening in [from; to) is spread evenly over
 * its range into bins of `binWidth` starting at the period Low; the POC is the middle of the fullest bin (the lowest
 * one on a tie). A candle with High = Low puts all its volume into one bin. A zero `binWidth` (flat history, ATR 0)
 * falls back to the finest bins allowed. Null without candles or volume.
 */
export function approximatePoc(lower: readonly Candle[], from: number, to: number, binWidth: number): number | null {
  const inPeriod = lower.filter((k) => k.t >= from && k.t < to);
  if (inPeriod.length === 0) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const k of inPeriod) {
    lo = Math.min(lo, k.l);
    hi = Math.max(hi, k.h);
  }
  const width = Math.max(binWidth > 0 ? binWidth : 0, (hi - lo) / MAX_BINS) || 1;
  const count = Math.max(1, Math.floor((hi - lo) / width) + 1);
  const bins = new Float64Array(count);
  const binOf = (price: number) => Math.min(count - 1, Math.max(0, Math.floor((price - lo) / width)));
  for (const k of inPeriod) {
    if (!(k.v > 0)) continue;
    const range = k.h - k.l;
    const first = binOf(k.l);
    const last = binOf(k.h);
    if (range <= 0 || first === last) {
      bins[first] += k.v;
      continue;
    }
    for (let i = first; i <= last; i++) {
      const overlap = Math.min(k.h, lo + (i + 1) * width) - Math.max(k.l, lo + i * width);
      if (overlap > 0) bins[i] += (k.v * overlap) / range;
    }
  }
  let best = -1;
  for (let i = 0; i < count; i++) if (bins[i] > 0 && (best < 0 || bins[i] > bins[best])) best = i;
  // the top bin may reach past the High (and a flat period has one bin of width 1): its middle is kept inside the range
  return best < 0 ? null : Math.min(hi, lo + (best + 0.5) * width);
}

/** A POC is naked until the price trades through it after its period: the current period's range covers it. */
export const pocTouched = (poc: number, cur: PeriodLevels["cur"]): boolean => cur !== null && cur.l <= poc && poc <= cur.h;

export interface PeriodLevel {
  kind: PeriodLevelKind;
  price: number;
  /** POC only: the price has touched it since its period closed, so it is drawn faded. */
  touched?: boolean;
}

/** The lines to draw: PH, PL, O, PM, then POC when known and PC when asked for. */
export function levelLines(levels: PeriodLevels, poc: number | null, withPc: boolean): PeriodLevel[] {
  const lines: PeriodLevel[] = [
    { kind: "PH", price: levels.ph }, { kind: "PL", price: levels.pl }, { kind: "O", price: levels.o },
    { kind: "PM", price: levels.pm },
  ];
  if (poc !== null) lines.push({ kind: "POC", price: poc, touched: pocTouched(poc, levels.cur) });
  if (withPc) lines.push({ kind: "PC", price: levels.pc });
  return lines;
}

/** `L` and the header switch: 4h → 1d → 1w → off → 4h. */
export function nextHtfLevels(current: "off" | HtfTF): "off" | HtfTF {
  const order = [...HTF_TIMEFRAMES, "off"] as const;
  return order[(order.indexOf(current) + 1) % order.length];
}
