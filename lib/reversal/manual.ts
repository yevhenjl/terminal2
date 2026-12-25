// The manual position calculator (PRD §10.7 «Калькулятор позиции для ручного плана»): the trader gives the entry and the
// stop, the takes come from the rules of the Trade Plan. Pure; nothing after the entry is read.

import { DEFAULTS } from "@/config/defaults";
import { roundToTick } from "@/lib/fib/levels";
import type { Candle, ReversalPlan } from "@/lib/types";
import { atr5, M5_MS, recentLegs } from "./leg";
import { minuteAtr } from "./trade-check";
import { beforeZone, complete, costShare, minuteLevels, planCosts, tradePlan, type PlanInput } from "./plan";

const CFG = DEFAULTS.reversal;

export interface ManualInput extends Pick<PlanInput, "entry" | "entryT" | "tickSize" | "spreadBps" | "takerFeeBps" | "zones" | "riskUsdt"> {
  /** The trader's stop: above the entry for a short, below it for a long. */
  sl: number;
  /** 5m and 1m candles that opened before the entry, ascending; the last one may be forming. */
  candles5m: readonly Candle[];
  candles1m: readonly Candle[];
}

export interface ManualPlan {
  plan: ReversalPlan;
  /** Where the takes come from: a leg against the trade, or multiples of the risk when there is none to take back. */
  takes: "leg" | "r";
}

/**
 * The Trade Plan of a manual entry and stop. The takes are those of a Reversal Setup from the newest 5m leg that ran against
 * the trade (up for a short) and still has three levels past the entry. Null with the stop on the entry itself, or with too
 * few 5m candles for ATR₅.
 */
export function manualPlan({ candles5m, candles1m, ...x }: ManualInput): ManualPlan | null {
  const entry = roundToTick(x.entry, x.tickSize);
  const sl = roundToTick(x.sl, x.tickSize);
  const atr = atr5(candles5m.filter((k) => k.t + M5_MS <= x.entryT));
  if (sl === entry || atr === null) return null;
  const side = sl > entry ? "short" : "long";
  const atr1m = minuteAtr(candles1m, x.entryT);
  for (const { a, b } of recentLegs(candles5m, side === "short")) {
    const plan = tradePlan({ ...x, side, sl, a, b, atr, atr1m, ...minuteLevels(candles1m, { a, b, atr, entryT: x.entryT }) });
    if (plan) return { plan, takes: "leg" };
  }
  const costs = planCosts(x.spreadBps, x.takerFeeBps);
  const here = { t: x.entryT, price: entry };
  const lines = { side, entry, sl } as const;
  const tp = beforeZone(takesInR(lines, costShare(costs) * entry, x.tickSize), { side, zones: x.zones, tickSize: x.tickSize }, entry);
  return {
    plan: complete({ ...lines, tp, riskUsdt: x.riskUsdt, timeStopBars: CFG.timeStopBars, anchorA: here, anchorB: here, entryT: x.entryT, atr, atr1m, costs }),
    takes: "r",
  };
}

/** The first ticks that give `manual.takesR` after costs; a price stays above zero. */
function takesInR({ side, entry, sl }: Pick<ReversalPlan, "side" | "entry" | "sl">, costs: number, tickSize: string): [number, number, number] {
  const d = side === "long" ? 1 : -1;
  const tick = Number(tickSize);
  const risk = Math.abs(sl - entry) + costs;
  const at = (r: number) => {
    const price = entry + d * (r * risk + costs);
    // past the price, never on it: in floats a take of exactly 1R may come out as 0.9999…
    const next = d > 0 ? Math.floor(price / tick + 1e-6) + 1 : Math.ceil(price / tick - 1e-6) - 1;
    return roundToTick(Math.max(next * tick, tick), tickSize);
  };
  const [r1, r2, r3] = CFG.manual.takesR;
  return [at(r1), at(r2), at(r3)];
}
