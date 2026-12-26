import { DEFAULTS } from "@/config/defaults";
import model from "@/config/pump-model.json";
import type { Pump } from "./detect";
import type { HourSeries } from "./series";

const CFG = DEFAULTS.pumps;
/** Further from the mean than this many deviations counts as this many, as when the weights were found. */
const CLIP = 4;
const PUMP_MEMORY_H = 90 * 24;

export interface PumpFeatures {
  vol30: number; vol7: number; range24: number; pumps90: number; since: number; ret3: number; ret14: number;
  dd14: number; pos90: number; turn: number; quiet14: number; futDrift: number; lowT: number;
}

export interface PumpState {
  features: PumpFeatures;
  /** ln(close / close 7 days ago). */
  ret7: number;
  quoteVolume24h: number;
  calm: boolean;
  /** Enough history and turnover for a forecast. */
  eligible: boolean;
}

interface Curve { score: number[]; p: number[] }
interface Weights { intercept: number; weights: number[]; mean: number[]; sd: number[]; calm: Curve; moving: Curve }

/** What the coin looks like at the last hour of its series. NaN where there are no candles that far back. */
export function pumpState(s: HourSeries, pumps: readonly Pump[]): PumpState {
  const t = s.c.length - 1;
  const close = s.c[t];
  const from = (hours: number) => Math.max(0, t - hours + 1);
  const turnover = (hours: number, back = 0) => {
    let sum = 0;
    for (let i = Math.max(0, t - back - hours + 1); i <= t - back; i++) sum += s.q[i];
    return sum;
  };
  const deviation = (hours: number) => {
    let n = 0, sum = 0, squares = 0;
    for (let i = Math.max(1, from(hours)); i <= t; i++) {
      const r = Math.log(s.c[i] / s.c[i - 1]);
      if (Number.isFinite(r)) { n++; sum += r; squares += r * r; }
    }
    return Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2));
  };
  const highest = (hours: number) => s.h.subarray(from(hours)).reduce((a, x) => (x > a ? x : a), -Infinity);
  const lowest = (hours: number) => s.l.subarray(from(hours)).reduce((a, x) => (x < a ? x : a), Infinity);
  const ret = (hours: number) => Math.log(close / (s.c[t - hours] ?? NaN));
  const recent = pumps.filter((p) => t - p.hit < PUMP_MEMORY_H);
  const since = Math.min(90, ...recent.map((p) => (t - p.hit) / 24));
  const [hi90, lo90] = [highest(PUMP_MEMORY_H), lowest(PUMP_MEMORY_H)];
  const quoteVolume24h = turnover(24);
  const ret7 = ret(168);
  let hours = 0;
  for (let i = from(1080); i <= t; i++) if (Number.isFinite(s.c[i])) hours++;
  return {
    features: {
      vol30: Math.log(deviation(720)), vol7: Math.log(deviation(168)), range24: Math.log(highest(24) / lowest(24)),
      pumps90: Math.log1p(recent.length), since, ret3: ret(72), ret14: ret(336), dd14: Math.log(close / highest(336)),
      pos90: (close - lo90) / (hi90 - lo90), turn: Math.log(quoteVolume24h + 1), quiet14: -Math.abs(ret(336)),
      futDrift: Math.log(turnover(168) / 7 / (turnover(720, 168) / 30)), lowT: quoteVolume24h < CFG.minQuoteVol24h ? 1 : 0,
    },
    ret7, quoteVolume24h,
    calm: since > CFG.calm.sinceDays && Math.abs(ret7) < CFG.calm.move,
    eligible: Number.isFinite(close) && quoteVolume24h >= CFG.forecast.minQuoteVol24h && hours >= CFG.forecast.minHours,
  };
}

/** Linear between the points, flat outside them. */
function read(curve: Curve, score: number): number {
  const { score: xs, p } = curve;
  if (score <= xs[0]) return p[0];
  for (let i = 1; i < xs.length; i++) {
    if (score <= xs[i]) return p[i - 1] + ((p[i] - p[i - 1]) * (score - xs[i - 1])) / (xs[i] - xs[i - 1]);
  }
  return p[p.length - 1];
}

function share(m: Weights, { features, calm }: PumpState): { score: number; share: number } {
  const names = model.features as (keyof PumpFeatures)[];
  const score = names.reduce((sum, name, i) => {
    const z = (features[name] - m.mean[i]) / m.sd[i];
    return Number.isFinite(z) ? sum + m.weights[i] * Math.min(CLIP, Math.max(-CLIP, z)) : sum;
  }, m.intercept);
  return { score, share: read(calm ? m.calm : m.moving, score) };
}

export interface PumpForecast { score: number; pumpShare: number; dumpShare: number }

/**
 * How often a pump and a fall of 25% followed within 7 days in like cases: the weights come from January–August 2026, the shares
 * from September–December, apart for calm and for moving coins. Null when the coin is too young or hardly traded.
 */
export function pumpForecast(state: PumpState): PumpForecast | null {
  if (!state.eligible) return null;
  const pump = share(model.pump, state);
  return { score: pump.score, pumpShare: pump.share, dumpShare: share(model.dump, state).share };
}
