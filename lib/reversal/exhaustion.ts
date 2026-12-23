// The Exhaustion Score E of a Reversal Setup (PRD §10.7 «Оценка истощения»): nine components, each 0…1 or unknown, and
// their weighted sum. Pure, shared with the backtest. There is no order book in it (ADR-0002).

import { DEFAULTS } from "@/config/defaults";
import { clamp01, ema, rvol } from "@/lib/indicators/core";
import { cvd, cvdDivergence } from "@/lib/indicators/delta";
import { utcDayStart, vwapNow } from "@/lib/indicators/vwap";
import { inZone } from "@/lib/fib/levels";
import type { HtfLevels } from "@/lib/levels/zones";
import type { Candle, ReversalComponents } from "@/lib/types";
import { beyond, M5_MS, type Move } from "./leg";

const CFG = DEFAULTS.reversal;
const MIN_MS = 60_000;

export type ReversalComponentKey = keyof ReversalComponents;
export type ReversalWeights = Record<ReversalComponentKey, number>;
export const REVERSAL_COMPONENTS = Object.keys(CFG.weights) as ReversalComponentKey[];

/** The largest minute of liquidations of the positions the move squeezes, and when it had fallen below 20% of that. */
export interface LiquidationPeak {
  at: number;
  usdt: number;
  fadedAt: number | null;
}

export interface ExhaustionInput extends Move {
  /** Closed 5m candles, ascending, and the forming one. */
  closed5m: readonly Candle[];
  forming5m: Candle | null;
  atr: number;
  /** When B was made (exchange ms), to the second while the server watched it. */
  bAt: number;
  /** 1m candles with the forming one, back to the UTC day's start and A; null without the on-demand stream. */
  candles1m: readonly Candle[] | null;
  /** ΔOI over A → B in percent; null = unknown. */
  oiLegPct: number | null;
  funding8hPct: number | null;
  /** «none» = watched, and nobody was liquidated; null = not known. */
  liquidation: LiquidationPeak | "none" | null;
  /** `liq.cascade` of the symbol now, USDT; null while its turnover is unknown. */
  cascadeUsdt: number | null;
  levels: HtfLevels | null;
  /** BTC over 15 minutes in percent; null = unknown, and for BTC itself. */
  btcChg15mPct: number | null;
}

/** One component: what part of its weight it gives, and the words for the plan card when that is more than nothing. */
export interface ComponentValue {
  value: number;
  reason?: string;
}

export type ComponentValues = Partial<Record<ReversalComponentKey, ComponentValue>>;

const signed = (x: number, digits: number) => `${x > 0 ? "+" : ""}${x.toFixed(digits)}`;
const flag = (on: boolean, reason: string): ComponentValue => (on ? { value: 1, reason } : { value: 0 });

/** Every component that has its data; one without is left out («нет данных»). */
export function exhaustionComponents(x: ExhaustionInput): ComponentValues {
  const all: Record<ReversalComponentKey, ComponentValue | null> = {
    vwap: vwapStretch(x), ema: emaStretch(x), climax: volumeClimax(x), flow: aggressionSpent(x), oiFunding: positioning(x),
    liq: liquidations(x), level: atLevel(x), candle: rejection(x), btc: btcNoHelp(x),
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)) as ComponentValues;
}

/** E = Σ weight · value over the known components, their weights scaled to a sum of 100; 0 when none is known. */
export function exhaustionScore(components: Partial<ReversalComponents>, weights: ReversalWeights = CFG.weights): number {
  let sum = 0;
  let total = 0;
  for (const key of REVERSAL_COMPONENTS) {
    const value = components[key];
    if (value === undefined) continue;
    sum += weights[key] * value;
    total += weights[key];
  }
  return total > 0 ? (sum / total) * 100 : 0;
}

/** Between what E may lie when some components are not in yet: with them at nothing and at their full weight. */
export function exhaustionBounds(
  components: Partial<ReversalComponents>, weights: ReversalWeights, pending: readonly ReversalComponentKey[],
): { min: number; max: number } {
  const all = (value: number) => exhaustionScore({ ...components, ...Object.fromEntries(pending.map((key) => [key, value])) }, weights);
  return { min: all(0), max: all(1) };
}

/**
 * «Тренд жив» whatever E says (PRD §10.7, the table of states): the price is still making its extreme, the OI has grown
 * since A, and the CVD of the leg is at its own extreme. Closed candles only: the delta of a forming one changes its sign
 * by the second, and the state would with it.
 */
export function isTrendFed({ up, a, b, closed5m, oiLegPct }: ExhaustionInput): boolean {
  if (oiLegPct === null || oiLegPct < CFG.trendOiRisePct) return false;
  const candles = closed5m.filter((k) => k.t >= a.t);
  if (candles.length < 2 || b.t < candles.at(-1)!.t) return false;
  const flow = cvd(candles, { from: 0 }) as number[];
  const now = flow.pop()!;
  return flow.every((v) => beyond(up, now, v));
}

const withForming = (closed: readonly Candle[], forming: Candle | null): readonly Candle[] => (forming ? [...closed, forming] : closed);

/**
 * The candles up to the one of B; on 1m, up to the minute of B's 5m candle that made the extreme. A top made in the first
 * seconds of a 5m candle comes before its minute does: then every candle before it, or the components that stand on the 1m
 * candles would fall out for those seconds and «Истощение» with them.
 */
export function upToTop(candles: readonly Candle[], { up, b }: Pick<Move, "up" | "b">): Candle[] {
  let top = -1;
  for (let i = 0; i < candles.length; i++) {
    const k = candles[i];
    if (k.t < b.t || k.t >= b.t + M5_MS) continue;
    if (top < 0 || (up ? k.h > candles[top].h : k.l < candles[top].l)) top = i;
  }
  return top < 0 ? candles.filter((k) => k.t < b.t) : candles.slice(0, top + 1);
}

/** (B − session VWAP) / σ as the line stood at B: from 1m candles like the chart's, from 5m ones until those are loaded. */
function vwapStretch(x: ExhaustionInput): ComponentValue | null {
  const day = utcDayStart(x.b.t);
  // right after 00:00 UTC σ is made of a few minutes and means nothing (as in H26)
  if (x.b.t + M5_MS - day < DEFAULTS.hints.vwap.minSessionMin * MIN_MS) return null;
  const candles = upToTop(x.candles1m ?? withForming(x.closed5m, x.forming5m), x);
  if (candles.length === 0 || candles[0].t > day) return null;
  const p = vwapNow(candles, day);
  if (!p || !(p.sigma > 0)) return null;
  const sigmas = (x.b.price - p.vwap) / p.sigma;
  const { fromSigmas, fullSigmas } = CFG.vwap;
  const value = clamp01(((x.up ? sigmas : -sigmas) - fromSigmas) / (fullSigmas - fromSigmas));
  return { value, ...(value > 0 && { reason: `${signed(sigmas, 1)}σ от VWAP` }) };
}

function emaStretch(x: ExhaustionInput): ComponentValue | null {
  const toTop = x.closed5m.findLastIndex((k) => k.t <= x.b.t) + 1;
  const mean = ema(x.closed5m.slice(0, toTop).map((k) => k.c), CFG.ema.period).at(-1);
  if (mean === undefined || mean === null) return null;
  const atrs = (x.b.price - mean) / x.atr;
  return flag((x.up ? atrs : -atrs) >= CFG.ema.minAtr, `${signed(atrs, 1)} ATR от EMA${CFG.ema.period}`);
}

/** The leg had a candle of RVOL ≥ 4, and the last two closed candles, both after it, have at most 0.6 of its volume. */
function volumeClimax({ a, b, closed5m }: ExhaustionInput): ComponentValue | null {
  let peak = -1;
  let ratio: number | null = null;
  for (let i = 0; i < closed5m.length; i++) {
    if (closed5m[i].t < a.t || closed5m[i].t > b.t) continue;
    if (peak >= 0 && closed5m[i].qv <= closed5m[peak].qv) continue;
    peak = i;
    ratio = rvol(closed5m[i].qv, M5_MS, M5_MS, closed5m.slice(Math.max(0, i - CFG.climax.rvolPeriod), i).map((k) => k.qv), CFG.climax.rvolPeriod);
  }
  if (peak < 0) return { value: 0 }; // no candle of the leg has closed yet
  if (ratio === null) return null;
  const after = closed5m.slice(peak + 1).slice(-CFG.climax.fadeBars);
  const faded = after.length === CFG.climax.fadeBars && after.every((k) => k.qv <= CFG.climax.fadeFrac * closed5m[peak].qv);
  return flag(ratio >= CFG.climax.minRvol && faded, `объём ×${ratio.toFixed(1)} угас`);
}

/**
 * The price made its extreme without the CVD of the leg (1m), or the last 5m candle, at the top or after it, closed with
 * the takers on the other side. A candle from before the top says nothing about the aggression at the top.
 */
/** The CVD of the leg did not go to a new extreme with the price at B. While the minute of B is not in, the CVD so far is asked. */
function cvdBehind(minutes: readonly Candle[], { up, b }: Pick<Move, "up" | "b">): boolean {
  const last = minutes.at(-1);
  if (!last || last.t >= b.t) return cvdDivergence(minutes) === (up ? "high" : "low");
  const flow = cvd(minutes, { from: 0 }) as number[];
  const now = flow.pop()!;
  return !flow.every((v) => beyond(up, now, v));
}

function aggressionSpent({ up, a, b, candles1m, closed5m }: ExhaustionInput): ComponentValue | null {
  if (candles1m && cvdBehind(upToTop(candles1m, { up, b }).filter((k) => k.t >= a.t), { up, b })) {
    return { value: 1, reason: `CVD не подтвердил ${up ? "вершину" : "дно"}` };
  }
  const last = closed5m.at(-1);
  if (!last || !(last.qv > 0)) return null;
  const share = last.takerBuyQv / last.qv;
  return flag(last.t >= b.t && beyond(!up, share, CFG.takerShare), `покупки тейкеров ${Math.round(share * 100)}%`);
}

/** ΔOI over the leg: the move was the squeezed side closing, or the crowd piled in and pays for it. */
function positioning({ up, oiLegPct: oi, funding8hPct: funding }: ExhaustionInput): ComponentValue | null {
  if (oi === null) return null;
  const { fallPct, risePct, funding8hPct, crowdedShare } = CFG.oiFunding;
  if (oi <= -fallPct) return { value: 1, reason: `OI ${signed(oi, 1)}% за колено` };
  if (oi < risePct) return { value: 0 };
  if (funding === null) return null;
  return (up ? funding : -funding) >= funding8hPct ? { value: crowdedShare, reason: `перегретые ${up ? "лонги" : "шорты"}` } : { value: 0 };
}

function liquidations({ up, bAt, liquidation: peak, cascadeUsdt }: ExhaustionInput): ComponentValue | null {
  if (peak === null) return null;
  if (peak === "none") return { value: 0 };
  if (cascadeUsdt === null) return null;
  const { fadeSec, nearTopMin } = CFG.liq;
  const over = peak.usdt >= cascadeUsdt && Math.abs(peak.at - bAt) <= nearTopMin * MIN_MS
    && peak.fadedAt !== null && peak.fadedAt - peak.at <= fadeSec * 1000;
  return flag(over, `ликвидации ${up ? "шортов" : "лонгов"} затихли`);
}

function atLevel({ up, b, prev, levels }: ExhaustionInput): ComponentValue | null {
  const { minStrength, nearPct, fib } = CFG.level;
  const zone = levels?.zones.find((z) => z.strength >= minStrength && inZone(b.price, z.lo, z.hi));
  if (zone) return { value: 1, reason: `зона старшего ТФ S${zone.strength}` };
  const near = up ? levels?.ph : levels?.pl;
  if (near && Math.abs(b.price - near) <= (nearPct / 100) * near) return { value: 1, reason: up ? "у PDH" : "у PDL" };
  if (prev) {
    const [from, to] = fib.map((k) => prev.from.price + k * (prev.to.price - prev.from.price)); // «Продолжение»
    if (inZone(b.price, from, to)) return { value: 1, reason: `Fib ${fib[0]}–${fib[1]}` };
  }
  return levels ? { value: 0 } : null;
}

/**
 * The 5m candle of B closed with a wick of at least half its range beyond the body, or the candle at or right after it
 * swallowed the body of the one before. Candles of a market without gaps open where the last one closed, so only the
 * close has to pass the other body's open.
 */
function rejection({ up, b, closed5m }: ExhaustionInput): ComponentValue | null {
  const i = closed5m.findIndex((k) => k.t === b.t);
  if (i < 0) return { value: 0 }; // still forming
  const k = closed5m[i];
  const range = k.h - k.l;
  const wick = up ? k.h - Math.max(k.o, k.c) : Math.min(k.o, k.c) - k.l;
  if (range > 0 && wick / range >= CFG.candle.wickFrac) return { value: 1, reason: `${up ? "верхняя" : "нижняя"} тень ${Math.round((wick / range) * 100)}%` };
  const engulfs = [i, i + 1].some((j) => {
    const [before, c] = [closed5m[j - 1], closed5m[j]];
    return before && c && beyond(up, before.c, before.o) && beyond(!up, c.c, c.o) && beyond(!up, c.c, before.o);
  });
  return flag(engulfs, `${up ? "медвежье" : "бычье"} поглощение`);
}

function btcNoHelp({ up, btcChg15mPct: btc }: ExhaustionInput): ComponentValue | null {
  return btc === null ? null : flag((up ? btc : -btc) <= CFG.btc.maxPct, "BTC не помогает");
}
