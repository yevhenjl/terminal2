// The manual position calculator (PRD §10.7 «Калькулятор позиции для ручного плана»): the trader gives the entry and the
// stop, the takes come from the rules of the Trade Plan. Pure; nothing after the entry is read.

import { DEFAULTS } from "@/config/defaults";
import { roundToTick } from "@/lib/fib/levels";
import type { Candle, ReversalPlan, Settings } from "@/lib/types";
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
  /** Setting `exitMode`; without it in parts. */
  exitMode?: Settings["exitMode"];
}

export interface ManualPlan {
  plan: ReversalPlan;
  /** Where the takes come from: a leg against the trade, multiples of the risk when there is none to take back, or the one take. */
  takes: "leg" | "r" | "single";
}

/**
 * The Trade Plan of a manual entry and stop. The takes are those of a Reversal Setup from the newest 5m leg that ran against
 * the trade (up for a short) and still has three levels past the entry. Null with the stop on the entry itself, or with too
 * few 5m candles for ATR₅. «Одним тейком» looks at no leg and no zone: the take is a multiple of the risk.
 */
export function manualPlan({ candles5m, candles1m, exitMode, ...x }: ManualInput): ManualPlan | null {
  const entry = roundToTick(x.entry, x.tickSize);
  const sl = roundToTick(x.sl, x.tickSize);
  const atr = atr5(candles5m.filter((k) => k.t + M5_MS <= x.entryT));
  if (sl === entry || atr === null) return null;
  const side = sl > entry ? "short" : "long";
  const atr1m = minuteAtr(candles1m, x.entryT);
  const costs = planCosts(x.spreadBps, x.takerFeeBps);
  const here = { t: x.entryT, price: entry };
  const lines = { side, entry, sl } as const;
  const rest = { ...lines, riskUsdt: x.riskUsdt, anchorA: here, anchorB: here, entryT: x.entryT, atr, atr1m, costs };
  if (exitMode === "single") {
    const { takeR, holdBars } = CFG.manual.single;
    return { plan: complete({ ...rest, tp: singleTake({ ...lines, costs }, takeR, x.tickSize), timeStopBars: holdBars, exit: "single" as const }), takes: "single" };
  }
  for (const { a, b } of recentLegs(candles5m, side === "short")) {
    const plan = tradePlan({ ...x, side, sl, a, b, atr, atr1m, ...minuteLevels(candles1m, { a, b, atr, entryT: x.entryT }) });
    if (plan) return { plan, takes: "leg" };
  }
  const tp = beforeZone(takesInR(lines, costShare(costs) * entry, x.tickSize), { side, zones: x.zones, tickSize: x.tickSize }, entry);
  return { plan: complete({ ...rest, tp, timeStopBars: CFG.timeStopBars }), takes: "r" };
}

/** «Одним тейком»: the take that gives `r` after costs, in all three places of the plan. */
export function singleTake({ costs, ...lines }: Pick<ReversalPlan, "side" | "entry" | "sl" | "costs">, r: number, tickSize: string): [number, number, number] {
  return takesInR(lines, costShare(costs) * lines.entry, tickSize, [r, r, r]);
}

/** The first ticks that give these R after costs; a price stays above zero. */
function takesInR({ side, entry, sl }: Pick<ReversalPlan, "side" | "entry" | "sl">, costs: number, tickSize: string, inR = CFG.manual.takesR): [number, number, number] {
  const d = side === "long" ? 1 : -1;
  const tick = Number(tickSize);
  const risk = Math.abs(sl - entry) + costs;
  const at = (r: number) => {
    const price = entry + d * (r * risk + costs);
    // past the price, never on it: in floats a take of exactly 1R may come out as 0.9999…
    const next = d > 0 ? Math.floor(price / tick + 1e-6) + 1 : Math.ceil(price / tick - 1e-6) - 1;
    return roundToTick(Math.max(next * tick, tick), tickSize);
  };
  const [r1, r2, r3] = inR;
  return [at(r1), at(r2), at(r3)];
}
