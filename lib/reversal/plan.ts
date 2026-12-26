// The Trade Plan (PRD §10.7 «План сделки»): entry, stop, three takes, R:R after costs and size. A pure function: the
// server plans a Trigger with it, the browser a dragged line or a manual plan (tickets 38, 39), the backtest its trades.
// Nothing here is executed anywhere.

import { DEFAULTS } from "@/config/defaults";
import { roundToTick } from "@/lib/fib/levels";
import { utcDayStart, vwapNow } from "@/lib/indicators/vwap";
import { approximatePoc } from "@/lib/levels/period";
import type { ScoredZone } from "@/lib/levels/zones";
import type { Candle, PlanCosts, ReversalPlan, Side } from "@/lib/types";
import { M5_MS, type Point } from "./leg";

const CFG = DEFAULTS.reversal;

export interface PlanInput {
  /** Side of the trade: short after a rise. */
  side: Side;
  /** Close of the trigger candle, and when it closed. */
  entry: number;
  entryT: number;
  a: Point;
  b: Point;
  /** The furthest price of the candles after B when it is beyond B. */
  extreme?: number;
  /** The trader's own stop (the manual calculator); without it the stop stands past B with a buffer. */
  sl?: number;
  atr: number;
  /** The average 1m candle before the entry (`minuteAtr`); null = unknown. */
  atr1m?: number | null;
  tickSize: string;
  /** Median spread, bps; null = unknown. */
  spreadBps: number | null;
  /** Taker fee a side, bps (setting `takerFeeBps`). */
  takerFeeBps: number;
  /** Take candidates beside the Fib levels; null = unknown. */
  anchoredVwap: number | null;
  sessionVwap: number | null;
  poc: number | null;
  zones: readonly ScoredZone[];
  riskUsdt: number;
}

/** Costs of the round trip: two taker fees, the spread and the slippage. */
export function planCosts(spreadBps: number | null, takerFeeBps: number): PlanCosts {
  const { spreadMult, plusBps, defaultBps } = DEFAULTS.backtest.slippageBps;
  return { feeBps: 2 * takerFeeBps, spreadBps, slippageBps: spreadBps === null ? defaultBps : spreadMult * spreadBps + plusBps };
}

/** The same as a share of the price. */
export const costShare = ({ feeBps, spreadBps, slippageBps }: PlanCosts): number => (feeBps + (spreadBps ?? 0) + slippageBps) / 10_000;

/** R:R after costs of each take, and the size that loses `riskUsdt` at the stop, costs included. */
export function planNumbers({ side, entry, sl, tp, cost, riskUsdt }: {
  side: Side; entry: number; sl: number; tp: readonly [number, number, number]; cost: number; riskUsdt: number;
}): Pick<ReversalPlan, "rrNet" | "sizeQty" | "sizeUsdt" | "riskUsdt"> {
  const d = side === "long" ? 1 : -1;
  const costs = cost * entry;
  const risk = Math.abs(sl - entry) + costs;
  const rr = (price: number) => (d * (price - entry) - costs) / risk;
  const sizeQty = riskUsdt / risk;
  return { rrNet: [rr(tp[0]), rr(tp[1]), rr(tp[2])], sizeQty, sizeUsdt: sizeQty * entry, riskUsdt };
}

/** The plan pays its costs: R:R ≥ 1.0 at TP1 and ≥ 1.5 at TP2, or ≥ 1.0 at its only take; else it is grey, «не окупает издержки». */
export const paysOff = ({ rrNet: [tp1, tp2], exit }: Pick<ReversalPlan, "rrNet" | "exit">): boolean =>
  tp1 >= CFG.minRrNet.tp1 && (exit === "single" || tp2 >= CFG.minRrNet.tp2);

/** Where the stop goes after TP1: the entry moved by the costs, so that the rest of the position loses nothing. */
export const breakEven = ({ side, entry, costs }: Pick<ReversalPlan, "side" | "entry" | "costs">): number =>
  entry * (1 + (side === "long" ? 1 : -1) * costShare(costs));

/** The plan with its entry, stop or takes at other prices: R:R, size and «широкий стоп» follow, by the same rules. */
export function replan(plan: ReversalPlan, lines: Partial<Pick<ReversalPlan, "entry" | "sl" | "tp">>): ReversalPlan {
  return complete({ ...plan, ...lines });
}

/** A plan of these lines with its numbers: R:R, size and «широкий стоп». */
export const complete = <T extends Omit<ReversalPlan, "rrNet" | "sizeQty" | "sizeUsdt" | "wideStop">>(plan: T) => ({
  ...plan, ...planNumbers({ ...plan, cost: costShare(plan.costs) }), wideStop: Math.abs(plan.sl - plan.entry) > CFG.maxStopAtr * plan.atr,
});

/** Null when the price has come back past A: nothing of the leg is left to take. */
export function tradePlan(x: PlanInput): ReversalPlan | null {
  const d = x.side === "long" ? 1 : -1;
  const tick = Number(x.tickSize);
  const at = (price: number) => roundToTick(price, x.tickSize);
  const entry = at(x.entry);

  const far = x.extreme === undefined ? x.b.price : d * (x.b.price - x.extreme) > 0 ? x.extreme : x.b.price;
  const { atr, ticks, includeSpread } = CFG.slBuffer;
  const spread = includeSpread && x.spreadBps !== null ? (x.spreadBps / 10_000) * entry : 0;
  const sl = at(x.sl ?? far - d * Math.max(atr * x.atr, ticks * tick, spread));

  const tp = takes(x, entry, at);
  if (!tp) return null;
  return complete({
    side: x.side, entry, sl, tp, riskUsdt: x.riskUsdt, timeStopBars: CFG.timeStopBars, anchorA: x.a, anchorB: x.b,
    entryT: x.entryT, atr: x.atr, ...(x.atr1m !== undefined && { atr1m: x.atr1m }), costs: planCosts(x.spreadBps, x.takerFeeBps),
  });
}

/**
 * TP1: the nearer of Fib 0.382 and the VWAP from A; TP2: of Fib 0.5 and the session VWAP; TP3: of Fib 0.618, the POC of the
 * leg and the price it started from (A). Each has to lie beyond the take before it, and the first two before A, or nothing is
 * left for the third (a session VWAP can lie past A). When the price is already past all
 * levels of a take, the next Fib retracement stands in. A VWAP or a POC so near A that the takes after it have no room is
 * passed over: then the retracements alone make the plan.
 */
function takes(x: PlanInput, entry: number, at: (price: number) => number): [number, number, number] | null {
  return takesFrom(x, entry, at) ?? takesFrom({ ...x, anchoredVwap: null, sessionVwap: null, poc: null }, entry, at);
}

function takesFrom(x: PlanInput, entry: number, at: (price: number) => number): [number, number, number] | null {
  const d = x.side === "long" ? 1 : -1;
  const tick = Number(x.tickSize);
  const fib = (k: number) => x.b.price - k * (x.b.price - x.a.price);
  const own = [
    [fib(CFG.tpFib[0]), x.anchoredVwap],
    [fib(CFG.tpFib[1]), x.sessionVwap],
    [fib(CFG.tpFib[2]), x.poc, x.a.price],
  ];
  const out: number[] = [];
  let last = entry;
  for (const [i, levels] of own.entries()) {
    const beforeA = (p: number) => i === own.length - 1 || d * (x.a.price - p) > tick / 2;
    // half a tick of slack: both prices are on the tick grid, but not exactly in floats
    const nearest = (prices: readonly (number | null)[]) => prices.filter((p) => p !== null).map(at)
      .filter((p) => d * (p - last) > tick / 2 && beforeA(p)).sort((p, q) => d * (p - q)).at(0);
    const next = nearest(levels) ?? nearest(CFG.tpFallback.map(fib));
    if (next === undefined) return null;
    out.push(next);
    last = next;
  }
  return beforeZone(out as [number, number, number], x, entry);
}

/** Every take behind a strong HTF Zone goes 2 ticks before the zone, so two of them can share a price. */
export function beforeZone(tp: [number, number, number], { side, zones, tickSize }: Pick<PlanInput, "side" | "zones" | "tickSize">, entry: number): [number, number, number] {
  const d = side === "long" ? 1 : -1;
  const tick = Number(tickSize);
  const { minStrength, ticksBefore } = CFG.tpZone;
  const ahead = zones.filter((z) => z.strength >= minStrength).map((z) => (d > 0 ? z.lo : z.hi))
    .filter((edge) => d * (edge - entry) > 0).sort((p, q) => d * (p - q)).at(0);
  if (ahead === undefined) return tp;
  const before = roundToTick(d * (ahead - entry) > ticksBefore * tick ? ahead - d * ticksBefore * tick : entry + d * tick, tickSize);
  return tp.map((p) => (d * (p - before) > 0 ? before : p)) as [number, number, number];
}

/**
 * The take candidates that come from the 1m candles up to the entry: the VWAP from A, the session VWAP and the POC of the
 * leg. Null where the candles do not reach back far enough (for the POC into the candle of A: the coin may have been listed in it).
 */
export function minuteLevels(minutes: readonly Candle[], { a, b, atr, entryT }: Pick<PlanInput, "a" | "b" | "atr" | "entryT">): Pick<PlanInput, "anchoredVwap" | "sessionVwap" | "poc"> {
  const reach = (from: number) => minutes.length > 0 && minutes[0].t <= from;
  const vwap = (from: number) => (reach(from) ? (vwapNow(minutes, from)?.vwap ?? null) : null);
  return {
    anchoredVwap: vwap(a.t), sessionVwap: vwap(utcDayStart(entryT)),
    poc: minutes.length > 0 && minutes[0].t < a.t + M5_MS ? approximatePoc(minutes, a.t, b.t + M5_MS, CFG.pocBinAtr * atr) : null,
  };
}
