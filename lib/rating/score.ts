// The Scalp Rating formula (PRD §10.6 steps 2–4): direction, eight components with weight renormalisation, four
// penalties, SR = max(0, …). Pure: every input is passed in, nothing reads the clock, the network or the settings.

import { DEFAULTS } from "@/config/defaults";
import { clamp01 } from "@/lib/indicators/core";
import { trapezoid } from "@/lib/indicators/scalp";
import type { BreakoutState, RatingRow, Settings, Side } from "@/lib/types";

const CFG = DEFAULTS.rating;

export type ComponentKey = keyof RatingRow["components"];
export type RatingWeights = RatingRow["components"];
/** What the trader can change in the settings besides the weights: filters, the NATR₅ trapezoid, penalties. */
export type RatingThresholds = Settings["srThresholds"];
export type DirectionSource = RatingRow["dSource"];
export const COMPONENT_KEYS: readonly ComponentKey[] = ["eff", "cost", "act", "setup", "liq", "vol", "flow", "ind"];

/** The Signal a symbol's direction and s_setup come from (an active Impulse or a Breakout that has not failed). */
export type RatingSignal =
  | { kind: "breakout15m"; side: Side; state: Exclude<BreakoutState, "failed">; strength: number }
  | { kind: "impulse5m"; side: Side };

/**
 * Step 2, the direction d: the side of an active Signal; else the side of a Reversal Setup in «Триггер»; else the sign
 * of the last hour's return, read by Direction Mode (`auto` = `momentum` until a backtest picks one). A flat hour is
 * read as up. Null when nothing gives a side (no signal and no hour yet).
 */
export function direction(
  signal: RatingSignal | null, reversalSide: Side | null, hourReturnPct: number | null, mode: Settings["directionMode"],
): { side: Side; source: DirectionSource } | null {
  if (signal) return { side: signal.side, source: "signal" };
  if (reversalSide) return { side: reversalSide, source: "reversalSetup" };
  if (hourReturnPct === null) return null;
  const up = hourReturnPct >= 0;
  const long = mode === "meanReversion" ? !up : up;
  return { side: long ? "long" : "short", source: "hourReturn" };
}

/** What the components and penalties read; null = not known (the component is left out, the penalty not applied). */
export interface RatingInputs {
  side: Side;
  dSource: DirectionSource;
  signal: RatingSignal | null;
  er12: number | null;
  costRatio: number | null;
  /** RVOLᵗᵒᵈ₁ₕ, or RVOL₁ₕ while the time-of-day profile is not loaded. */
  rvol: number | null;
  quoteVol24h: number;
  natr5: number | null;
  oiChg1hPct: number | null;
  cvd1h: number | null;
  rs1hPct: number | null;
  /** |close − EMA20| / ATR₅ on 5m; null without enough candles. */
  stretchAtr: number | null;
  /** Funding rate per 8 h in percent (0.01 = 0.01 %), with its sign. */
  funding8hPct: number | null;
  /** Minutes to the next funding payment. */
  fundingInMin: number | null;
  chop: number | null;
}

/** Step 3: each component in [0; 1], or absent when its data is missing. */
export function components(x: RatingInputs, natr5: RatingThresholds["natr5"]): Partial<Record<ComponentKey, number>> {
  const s = CFG.scales;
  const d = x.side === "long" ? 1 : -1;
  const out: Partial<Record<ComponentKey, number>> = {};
  if (x.er12 !== null) out.eff = clamp01((x.er12 - s.eff.from) / s.eff.span);
  if (x.costRatio !== null) out.cost = clamp01((s.cost.from - x.costRatio) / s.cost.span);
  if (x.rvol !== null) out.act = clamp01((x.rvol - s.act.from) / s.act.span);
  out.setup = setupScore(x.signal);
  if (x.quoteVol24h > 0) out.liq = clamp01(Math.log10(x.quoteVol24h / s.liq.floorUsdt) / Math.log10(s.liq.ceilMult));
  if (x.natr5 !== null) {
    out.vol = trapezoid(x.natr5, natr5.zeroBelowPct, natr5.fullFromPct, natr5.fullToPct, natr5.zeroAbovePct);
  }
  if (x.oiChg1hPct !== null && x.cvd1h !== null) {
    const cvdAgrees = Math.sign(x.cvd1h) === d ? 1 : 0;
    out.flow = s.flow.oiShare * clamp01(x.oiChg1hPct / s.flow.oiPct) + s.flow.cvdShare * cvdAgrees;
  }
  if (x.rs1hPct !== null) out.ind = clamp01((d * x.rs1hPct) / s.ind.rsPct);
  return out;
}

/** s_setup: Breakout state multiplier × Breakout Strength / 100; an Impulse a flat 0.5; no Signal 0. */
export function setupScore(signal: RatingSignal | null): number {
  if (!signal) return 0;
  if (signal.kind === "impulse5m") return CFG.setup.impulse;
  return CFG.setup[signal.state] * clamp01(signal.strength / 100);
}

/**
 * The weights of the known components scaled so they add up to 100 (PRD §10.6: a zero in place of an unknown value
 * would pull the coin down). Unknown components get no weight. Empty when no weight is left.
 */
export function renormalise(weights: RatingWeights, known: readonly ComponentKey[]): Partial<Record<ComponentKey, number>> {
  const total = known.reduce((sum, k) => sum + Math.max(0, weights[k]), 0);
  const out: Partial<Record<ComponentKey, number>> = {};
  if (!(total > 0)) return out;
  for (const k of known) out[k] = (Math.max(0, weights[k]) * 100) / total;
  return out;
}

export type PenaltyCode = "overheat" | "crowdedFunding" | "fundingSoon" | "chop";

/** Step 4: the penalties that apply, with their points (positive numbers, subtracted); one set to 0 points is off. */
export function penalties(x: RatingInputs, t: RatingThresholds): { code: PenaltyCode; points: number }[] {
  const out: { code: PenaltyCode; points: number }[] = [];
  const d = x.side === "long" ? 1 : -1;
  // stretch is an argument for a reversal trade, not against it
  if (x.stretchAtr !== null && x.stretchAtr > t.overheatAtr && x.dSource !== "reversalSetup") {
    out.push({ code: "overheat", points: t.penalties.overheat });
  }
  if (x.funding8hPct !== null && Math.abs(x.funding8hPct) >= t.crowdedFunding8hPct && Math.sign(x.funding8hPct) === d) {
    out.push({ code: "crowdedFunding", points: t.penalties.crowdedFunding });
  }
  if (x.fundingInMin !== null && x.fundingInMin >= 0 && x.fundingInMin < t.fundingSoonMin) {
    out.push({ code: "fundingSoon", points: t.penalties.fundingSoon });
  }
  if (x.chop !== null && x.chop > t.chopThreshold) out.push({ code: "chop", points: t.penalties.chop });
  return out.filter((p) => p.points > 0);
}

export interface Score {
  components: Partial<Record<ComponentKey, number>>;
  /** Weight × component of each known component, after renormalisation: what it adds to SR. */
  points: Partial<Record<ComponentKey, number>>;
  penalties: { code: PenaltyCode; points: number }[];
  /** SR = max(0, Σ points − Σ penalties). */
  sr: number;
}

/** SR of one symbol at one recalculation (before the EMA smoothing of step 5). */
export function score(x: RatingInputs, weights: RatingWeights, thresholds: RatingThresholds): Score {
  const comps = components(x, thresholds.natr5);
  const w = renormalise(weights, COMPONENT_KEYS.filter((k) => comps[k] !== undefined));
  const points: Partial<Record<ComponentKey, number>> = {};
  let sum = 0;
  for (const k of COMPONENT_KEYS) {
    const c = comps[k];
    const wk = w[k];
    if (c === undefined || wk === undefined) continue;
    points[k] = c * wk;
    sum += c * wk;
  }
  const pens = penalties(x, thresholds);
  for (const p of pens) sum -= p.points;
  return { components: comps, points, penalties: pens, sr: Math.max(0, sum) };
}
