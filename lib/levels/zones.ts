// Layer 2 of the higher-timeframe levels (PRD §5 «Слой 2. Swing-зоны»): support and resistance zones from fractal
// pivots of the higher timeframe, their reactions and tests, breaks with a role flip, and the Zone Strength S 0–10.
// Pure functions over plain candle arrays (closed candles only), shared with the screener and the backtest; they never
// read the clock. Every ATR here is one number: ATR(14) of the higher timeframe at the newest closed candle.

import { DEFAULTS } from "@/config/defaults";
import { atrWilder } from "@/lib/indicators/core";
import type { Candle, HtfTF, Side } from "@/lib/types";
import { roundToTick } from "@/lib/fib/levels";
import { periodLevels, type PeriodLevel } from "./period";

const CFG = DEFAULTS.levels;

/** R: resistance (price below it), S: support (price above it). */
export type ZoneRole = "R" | "S";

export interface Pivot {
  /** Index in the candle array and the candle's open time. */
  index: number;
  t: number;
  /** high: a pivot high (fractal up), low: a pivot low. */
  kind: "high" | "low";
}

/**
 * Fractal pivots (step 1): a candle whose High is above the Highs of the `k` candles before it and not below those of
 * the `k` after it (of a run of equal Highs the first one is the pivot); pivot lows the same way down. The last `k`
 * candles cannot be pivots yet.
 */
export function findPivots(candles: readonly Candle[], k: number): Pivot[] {
  const out: Pivot[] = [];
  for (let i = k; i < candles.length - k; i++) {
    const c = candles[i];
    let high = true;
    let low = true;
    for (let j = i - k; j <= i + k && (high || low); j++) {
      if (j === i) continue;
      const o = candles[j];
      if (j < i ? o.h >= c.h : o.h > c.h) high = false;
      if (j < i ? o.l <= c.l : o.l < c.l) low = false;
    }
    if (high) out.push({ index: i, t: c.t, kind: "high" });
    if (low) out.push({ index: i, t: c.t, kind: "low" });
  }
  return out;
}

export interface Band {
  lo: number;
  hi: number;
}

/**
 * The zone of one pivot (step 2): High down to the top of the body for a pivot high, Low up to the bottom of the body
 * for a pivot low. Narrower than `min`·ATR it widens evenly around its middle; wider than `max`·ATR it is cut back on
 * the wick side (the body edge stays).
 */
export function pivotBand(
  c: Pick<Candle, "o" | "h" | "l" | "c">, kind: Pivot["kind"], atr: number, width: { min: number; max: number } = CFG.zoneWidthAtr,
): Band {
  let lo = kind === "high" ? Math.max(c.o, c.c) : c.l;
  let hi = kind === "high" ? c.h : Math.min(c.o, c.c);
  const min = width.min * atr;
  const max = width.max * atr;
  if (hi - lo < min) {
    const mid = (lo + hi) / 2;
    lo = mid - min / 2;
    hi = mid + min / 2;
  } else if (hi - lo > max) {
    if (kind === "high") hi = lo + max;
    else lo = hi - max;
  }
  return { lo, hi };
}

export interface ZoneSeed extends Band {
  /** The pivots merged into it, oldest first. */
  pivots: Pivot[];
}

/**
 * Merging (step 3): going up by the middle of the zones, a zone joins the cluster below it when the two overlap or
 * their middles are closer than `mergeAtr`·ATR, and only while the union stays within 1·ATR («не шире 1 × ATR»): a
 * cluster never grows past that, so a range full of pivots keeps several zones instead of collapsing into one band.
 */
export function mergeBands(seeds: readonly ZoneSeed[], atr: number, mergeAtr: number = CFG.mergeAtr, maxAtr: number = CFG.zoneWidthAtr.max): ZoneSeed[] {
  const mid = (b: Band) => (b.lo + b.hi) / 2;
  const sorted = [...seeds].sort((a, b) => mid(a) - mid(b) || a.pivots[0].index - b.pivots[0].index);
  const out: ZoneSeed[] = [];
  for (const seed of sorted) {
    const last = out.at(-1);
    const lo = Math.min(last?.lo ?? seed.lo, seed.lo);
    const hi = Math.max(last?.hi ?? seed.hi, seed.hi);
    const near = last && ((seed.lo <= last.hi && last.lo <= seed.hi) || Math.abs(mid(seed) - mid(last)) < mergeAtr * atr);
    if (last && near && hi - lo <= maxAtr * atr * (1 + 1e-9)) {
      out[out.length - 1] = { lo, hi, pivots: [...last.pivots, ...seed.pivots].sort((a, b) => a.index - b.index) };
    } else {
      out.push({ lo: seed.lo, hi: seed.hi, pivots: [...seed.pivots] });
    }
  }
  return out;
}

/** One HTF Zone with what its history says; the strength comes on top from {@link zoneStrength}. */
export interface HtfZone extends Band {
  /** Its oldest pivot, «high:<open time>»: the edges move with the ATR of every HTF close, this does not. */
  key: string;
  /** Role now: the role of its oldest pivot, flipped by every break. */
  role: ZoneRole;
  /** Open times of the merged pivot candles, oldest first. */
  pivotTs: number[];
  /** Touches followed by a move of ≥ 1·ATR away within 5 candles / touches without one (step 4). */
  reactions: number;
  tests: number;
  /** A reaction came after a break, in the new role. */
  roleChanged: boolean;
  /** The last reaction started within the last 20 candles. */
  recentReaction: boolean;
  /** Open time of the candle that broke it last (closed beyond the far edge), null while never broken. */
  brokenT: number | null;
}

/**
 * The history of one zone (steps 4 and 6) from its oldest pivot candle on. A touch is a run of candles whose range
 * reaches the zone; it is a reaction when within that candle and the next `withinBars` the price gets `minAtr`·ATR
 * away from the zone on the side of its role at the touch (below a resistance, above a support) before any break, a
 * test when those candles pass without it; a touch whose candles have not all closed yet counts as neither. A break is
 * a close beyond the far edge (above a resistance, below a support): the role flips. A broken zone is gone (null) once
 * a close is farther than `brokenExpiry.atr`·ATR from it or `brokenExpiry.bars` candles pass without a touch.
 */
export function walkZone(seed: ZoneSeed, candles: readonly Candle[], atr: number): HtfZone | null {
  const { lo, hi } = seed;
  const start = seed.pivots[0].index;
  const last = candles.length - 1;
  const away = CFG.reaction.minAtr * atr;
  const within = CFG.reaction.withinBars;
  // the role while each candle closes: index j holds the role in force when candle j opens
  const roles: ZoneRole[] = [];
  let role: ZoneRole = seed.pivots[0].kind === "high" ? "R" : "S";
  let brokenAt = -1;
  let firstBreak = Infinity;
  let lastTouch = start;
  let expired = false;
  for (let j = start; j <= last; j++) {
    roles[j] = role;
    const c = candles[j];
    if (c.l <= hi && c.h >= lo) lastTouch = j;
    if (role === "R" ? c.c > hi : c.c < lo) {
      role = role === "R" ? "S" : "R";
      brokenAt = j;
      firstBreak = Math.min(firstBreak, j);
      lastTouch = j;
      continue;
    }
    if (brokenAt >= 0 && (Math.max(c.c - hi, lo - c.c) > CFG.brokenExpiry.atr * atr || j - lastTouch >= CFG.brokenExpiry.bars)) {
      expired = true;
    }
  }
  if (expired) return null;

  let reactions = 0;
  let tests = 0;
  let roleChanged = false;
  let lastReaction = -1;
  let touching = false;
  for (let j = start; j <= last; j++) {
    const c = candles[j];
    const touch = c.l <= hi && c.h >= lo;
    // a break ends the touch: a retest right after it is a new touch in the new role
    if (touch && (!touching || roles[j] !== roles[j - 1])) {
      const r = roles[j];
      let reacted = false;
      let resolved = false;
      for (let m = j; m <= Math.min(last, j + within); m++) {
        const k = candles[m];
        // a break before any reaction ends the touch as a test (in a candle that does both, its close wins)
        if (r === "R" ? k.c > hi : k.c < lo) {
          resolved = true;
          break;
        }
        if (r === "R" ? k.l <= lo - away : k.h >= hi + away) {
          reacted = true;
          break;
        }
      }
      if (reacted) {
        reactions++;
        lastReaction = j;
        if (j > firstBreak) roleChanged = true;
      } else if (resolved || j + within <= last) {
        tests++;
      }
    }
    touching = touch;
  }
  return {
    key: `${seed.pivots[0].kind}:${seed.pivots[0].t}`, lo, hi, role, pivotTs: seed.pivots.map((p) => p.t), reactions, tests, roleChanged,
    recentReaction: lastReaction >= 0 && last - lastReaction <= CFG.recentReactionBars,
    brokenT: brokenAt >= 0 ? candles[brokenAt].t : null,
  };
}

export interface ZonesModel {
  /** ATR(14) of the higher timeframe at the newest closed candle. */
  atr: number;
  /** Open time of the newest closed candle the zones were built from. */
  t: number;
  zones: HtfZone[];
}

/**
 * Every live HTF Zone from the closed candles of `htf` (ascending; a forming candle is left out by the caller or here
 * by its `closed` flag): pivots → bands → merging → history. Null with too few candles for ATR(14).
 */
export function buildZones(candles: readonly Candle[], htf: HtfTF, atrPeriod = CFG.atrPeriod): ZonesModel | null {
  const closed = candles.at(-1)?.closed === false ? candles.slice(0, -1) : candles;
  const atr = atrWilder(closed, atrPeriod).at(-1);
  if (atr === null || atr === undefined || !(atr > 0)) return null;
  const pivots = findPivots(closed, CFG.pivotK[htf]);
  const seeds = pivots.map((p) => ({ ...pivotBand(closed[p.index], p.kind, atr), pivots: [p] }));
  const zones: HtfZone[] = [];
  for (const seed of mergeBands(seeds, atr)) {
    const zone = walkZone(seed, closed, atr);
    if (zone) zones.push(zone);
  }
  return { atr, t: closed.at(-1)!.t, zones };
}

/** Step of the round numbers near `price`: 5·10^(digits − 2), e.g. 5 000 for 97 000, 50 for 180, 0.5 for 2.3. */
export function roundStep(price: number, mult: number = CFG.roundStepMult): number {
  return mult * 10 ** (Math.floor(Math.log10(price)) - 1);
}

/** A multiple of {@link roundStep} lies inside the band. */
export function hasRoundNumber(band: Band): boolean {
  const mid = (band.lo + band.hi) / 2;
  if (!(mid > 0)) return false;
  const step = roundStep(mid);
  return Math.floor(band.hi / step) * step >= band.lo;
}

/** What else the chart knows that can confirm a zone (step 5, «совпадения»). */
export interface Confluences {
  /** Prices of the period levels (PH, PL, O, PM…). */
  periodLevels?: readonly number[];
  /** The previous period's POC while it is naked; null otherwise. */
  nakedPoc?: number | null;
  /** The Fib 1.414–1.618 zone of the chart's grid (either order), null without a grid. */
  fibZone?: readonly [number, number] | null;
}

/** Number of confluences inside the band, each kind counted once: period level, naked POC, round number, Fib zone. */
export function countConfluences(band: Band, c: Confluences): number {
  const inside = (p: number) => p >= band.lo && p <= band.hi;
  let n = 0;
  if (c.periodLevels?.some(inside)) n++;
  if (c.nakedPoc != null && inside(c.nakedPoc)) n++;
  if (hasRoundNumber(band)) n++;
  if (c.fibZone) {
    const [a, b] = c.fibZone;
    if (Math.min(a, b) <= band.hi && Math.max(a, b) >= band.lo) n++;
  }
  return n;
}

/**
 * Zone Strength S 0–10 (step 5): 2·min(reactions, 3) + 1.5·[role changed] + 1·[reaction within 20 candles]
 * + 1·confluences − max(0, tests − 3), rounded and cut to 0…10.
 */
export function zoneStrength(zone: Pick<HtfZone, "reactions" | "tests" | "roleChanged" | "recentReaction">, confluences: number): number {
  const s = 2 * Math.min(zone.reactions, 3) + 1.5 * (zone.roleChanged ? 1 : 0) + (zone.recentReaction ? 1 : 0)
    + confluences - Math.max(0, zone.tests - CFG.freeTests);
  return Math.min(10, Math.max(0, Math.round(s)));
}

/** A zone with its role and strength: what the Breakout Strength adjustment reads. */
export interface ScoredZone extends Band {
  role: ZoneRole;
  strength: number;
}

/**
 * Every live HTF Zone with its Zone Strength (PRD §5 Layer 2) as the screener and the Trade Plan know it: the confluences are the
 * period levels of the same candles and round numbers (the naked POC and the Fib zone belong to a chart).
 */
export function scoredZones(candles: readonly Candle[], htf: HtfTF, nowMs: number): ScoredZone[] {
  const model = buildZones(candles.filter((k) => k.closed), htf, DEFAULTS.levels.atrPeriod);
  if (!model) return [];
  const p = periodLevels(candles, htf, nowMs, DEFAULTS.levels.atrPeriod);
  const prices = p ? [p.ph, p.pl, p.o, p.pm] : [];
  return model.zones.map((z) => ({ lo: z.lo, hi: z.hi, role: z.role, strength: zoneStrength(z, countConfluences(z, { periodLevels: prices })) }));
}

export interface ShownZone extends Band {
  /** The same zone after a rebuild has the same key (see {@link HtfZone}). */
  key: string;
  role: ZoneRole;
  strength: number;
  broken: boolean;
}

/** A zone as it is drawn, with its exact band: the distance from the price is taken from that. */
export interface ScoredShownZone {
  band: Band;
  shown: ShownZone;
}

/** The zones strong enough to draw (step 7: S ≥ 3), their edges rounded to `tick`; nothing here depends on the price. */
export function scoreZones(model: ZonesModel, confluences: Confluences, tick: number | string | null = null): ScoredShownZone[] {
  const edge = (price: number) => (tick ? roundToTick(price, tick) : price);
  return model.zones.map((z) => ({
    band: z, shown: { key: z.key, lo: edge(z.lo), hi: edge(z.hi), role: z.role, strength: zoneStrength(z, countConfluences(z, confluences)), broken: z.brokenT !== null },
  })).filter(({ shown }) => shown.strength >= CFG.minZoneStrength);
}

/**
 * The zones to draw (step 7): within ±`rangeAtr`·ATR of the price (0 when the price is inside), at most 3 above
 * the price and 3 below it (by their middle), the strongest first, then the nearest.
 */
export function pickZones(scored: readonly ScoredShownZone[], atr: number, price: number): ShownZone[] {
  const reach = CFG.rangeAtr * atr;
  const near = scored.map(({ band, shown }) => ({ shown, mid: (band.lo + band.hi) / 2, d: Math.max(0, band.lo - price, price - band.hi) }))
    .filter(({ d }) => d <= reach)
    .sort((a, b) => b.shown.strength - a.shown.strength || a.d - b.d);
  const above = near.filter(({ mid }) => mid >= price).slice(0, CFG.maxPerSide);
  const below = near.filter(({ mid }) => mid < price).slice(0, CFG.maxPerSide);
  return [...above, ...below].map(({ shown }) => shown);
}

export const selectZones = (model: ZonesModel, price: number, confluences: Confluences = {}): ShownZone[] =>
  pickZones(scoreZones(model, confluences), model.atr, price);

/** What confirms the zones of a chart (PRD §5 «Слой 2»): its period levels, the naked POC and the zone of its Fib grid. */
export function chartConfluences(lines: readonly PeriodLevel[], fibZone: Confluences["fibZone"]): Confluences {
  const poc = lines.find((l) => l.kind === "POC");
  return { periodLevels: lines.filter((l) => l.kind !== "POC").map((l) => l.price), nakedPoc: poc && !poc.touched ? poc.price : null, fibZone };
}

/** Fill opacity by S: 10% at S 3 up to 35% at S 10. */
export function zoneAlpha(strength: number): number {
  const { min, max } = CFG.zoneStyle.alpha;
  const t = Math.min(1, Math.max(0, (strength - CFG.minZoneStrength) / (10 - CFG.minZoneStrength)));
  return min + (max - min) * t;
}

const TF_AXIS: Record<HtfTF, string> = { "4h": "4Ч", "1d": "1Д", "1w": "1Н" };

/** Price axis label of a zone: «1Д R S7». */
export const zoneLabel = (htf: HtfTF, zone: Pick<ShownZone, "role" | "strength">): string => `${TF_AXIS[htf]} ${zone.role} S${zone.strength}`;

/**
 * Breakout Strength adjustment from the HTF Zones (PRD §5 «Связь с подсказками и сигналами»), in points. A zone
 * stands against the break when its far edge is beyond the level in the direction of the break, whatever its role:
 * the role changes only on an HTF close, and a zone the price fell through today already caps a long. +5 when such a
 * zone with S ≥ 3 (a weaker one is not drawn either) coincides with the breakout level (within 0.5·ATR15 of it) and the
 * price is already past its far edge, i.e. it breaks together with the level; −5 when a strong one (S ≥ 6) is still
 * ahead: it coincides with the level and the price has not cleared it yet, or its near edge is within 1·ATR15 beyond
 * the level. Both can apply (0 then).
 */
export function zoneBreakoutAdjustment(input: {
  zones: readonly ScoredZone[];
  side: Side;
  level: number;
  price: number;
  atr15: number;
}): number {
  const B = CFG.breakout;
  const { side, level, price, atr15 } = input;
  const s = side === "long" ? 1 : -1;
  let bonus = false;
  let obstacle = false;
  for (const z of input.zones) {
    // near and far edges as seen from the level in the direction of the break
    const near = side === "long" ? z.lo : z.hi;
    const far = side === "long" ? z.hi : z.lo;
    if (s * (far - level) <= 0) continue; // entirely behind the level: already broken through
    const gap = Math.max(0, s * (near - level));
    const coincides = gap <= B.coincideAtr15 * atr15;
    const cleared = s * (price - far) > 0;
    if (coincides && cleared) {
      if (z.strength >= CFG.minZoneStrength) bonus = true;
    }
    else if (z.strength >= B.strongZone && (coincides || gap <= B.obstacleAtr15 * atr15)) obstacle = true;
  }
  return (bonus ? B.points : 0) - (obstacle ? B.points : 0);
}

/** Higher-timeframe levels of the symbol: its zones with their strength, and the previous period's High and Low. */
export interface HtfLevels {
  zones: readonly ScoredZone[];
  ph: number | null;
  pl: number | null;
}

/** The levels at `nowMs`, from closed candles of `htf` and the forming one. */
export function htfLevels(candles: readonly Candle[], htf: HtfTF, nowMs: number): HtfLevels {
  const p = periodLevels(candles, htf, nowMs, DEFAULTS.levels.atrPeriod);
  return { zones: scoredZones(candles, htf, nowMs), ph: p?.ph ?? null, pl: p?.pl ?? null };
}
