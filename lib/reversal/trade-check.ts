// «Проверка» of a Trade Plan: what is wrong with a trade whatever the price does next. The stop inside the noise of the 1m
// candles, an isolated liquidation before the stop, costs that eat the risk, a TP1 that is reached often and pays little. Pure; it warns and forbids nothing, and what is
// not known is never shown as fine.

import { DEFAULTS } from "@/config/defaults";
import { plainPrice } from "@/lib/chart/price-format";
import type { Candle, ReversalPlan } from "@/lib/types";
import { costShare } from "./plan";
import { minLeverage } from "./plan-lines";

const CFG = DEFAULTS.reversal.check;
const MIN_MS = 60_000;
// 1.5 / 0.5 may come out a hair below 3
const EPS = 1e-9;

export type CheckLevel = "ok" | "warn" | "bad";

/** Up to `maxNotional` USDT a position needs `rate` of it as maintenance margin and may have `maxLeverage`; ascending. */
export interface MarginTier {
  maxNotional: number;
  rate: number;
  maxLeverage: number;
}

export interface TradeChecks {
  /** The stop in average 1m candles, and the price from which on it stands outside the noise; null = unknown. */
  noise: { level: CheckLevel; ratio: number | null; quietFrom: number | null };
  /** Isolated margin: the highest leverage that is not liquidated before the stop, and the one the deposit needs. */
  margin: { level: CheckLevel; safe: number | null; needed: number | null };
  /** Costs as a share of the way to the stop, and the share of wins that pays them with a take as far as the stop. */
  costs: { level: CheckLevel; share: number; hitRate: number };
  /** The share of trades that has to reach TP1 before the stop to pay the costs, and the share of random entries that does. */
  tp1: { level: CheckLevel; needed: number; chance: number };
}

export function checkTrade(
  plan: Pick<ReversalPlan, "side" | "entry" | "sl" | "tp" | "sizeUsdt" | "costs" | "atr1m">,
  { tiers, depositUsdt }: { tiers: readonly MarginTier[] | null; depositUsdt: number },
): TradeChecks {
  const { side, entry, sl, tp } = plan;
  const stop = Math.abs(sl - entry);
  const costs = costShare(plan.costs) * entry / stop;
  return {
    noise: noiseOf(plan, stop), margin: marginOf(plan, stop / entry, tiers, depositUsdt), costs: costsOf(costs),
    tp1: tp1Of((side === "long" ? 1 : -1) * (tp[0] - entry) / stop, costs),
  };
}

function noiseOf({ side, entry, sl, tp, atr1m }: Parameters<typeof checkTrade>[0], stop: number): TradeChecks["noise"] {
  if (!atr1m) return { level: "warn", ratio: null, quietFrom: null };
  const ratio = stop / atr1m;
  const d = side === "long" ? -1 : 1;
  // with as many decimals as the plan's own prices, away from the entry
  const scale = 10 ** Math.max(...[entry, sl, ...tp].map((p) => (plainPrice(p).split(".")[1] ?? "").length));
  const quiet = (entry + d * CFG.noise.ok * atr1m) * scale;
  const quietFrom = (d < 0 ? Math.floor(quiet + EPS * scale) : Math.ceil(quiet - EPS * scale)) / scale;
  return { level: atLeast(ratio, CFG.noise), ratio, quietFrom };
}

function marginOf(plan: Pick<ReversalPlan, "sizeUsdt">, stopShare: number, tiers: readonly MarginTier[] | null, depositUsdt: number): TradeChecks["margin"] {
  const needed = minLeverage(plan, depositUsdt);
  const tier = tiers?.find((t) => plan.sizeUsdt <= t.maxNotional) ?? tiers?.at(-1);
  const safe = tier ? Math.min(tier.maxLeverage, Math.max(1, Math.floor(1 / (CFG.margin.buffer * stopShare + tier.rate)))) : null;
  return { level: safe === null || needed === null ? "warn" : needed > safe ? "bad" : "ok", safe, needed };
}

const costsOf = (share: number): TradeChecks["costs"] => ({
  level: share <= CFG.costs.ok + EPS ? "ok" : share <= CFG.costs.warn + EPS ? "warn" : "bad",
  share, hitRate: Math.min(1, (1 + share) / 2),
});

/**
 * `take`: the way to TP1, `costs`: both as shares of the way to the stop. Without an edge the price reaches TP1 first in
 * 1 / (1 + take) of the trades, and what is left of the position after TP1 is worth its price there however it is led, so
 * neither the split of the exits nor the stop at break-even is in it. `needed` is the same as 1 / (1 + R:R after costs).
 * The time stop is left out.
 */
function tp1Of(take: number, costs: number): TradeChecks["tp1"] {
  const way = 1 + Math.max(0, take);
  return { level: take <= costs + EPS ? "bad" : take < 1 - EPS ? "warn" : "ok", needed: Math.min(1, (1 + costs) / way), chance: 1 / way };
}

const atLeast = (value: number, { ok, warn }: { ok: number; warn: number }): CheckLevel =>
  (value >= ok - EPS ? "ok" : value >= warn - EPS ? "warn" : "bad");

/** The average High − Low of the 1m candles that closed right before `t`; null when some of them are missing. */
export function minuteAtr(minutes: readonly Candle[], t: number): number | null {
  const n = CFG.noise.candles;
  const last = minutes.filter((k) => k.t + MIN_MS <= t && k.t >= t - (n + 1) * MIN_MS).slice(-n);
  if (last.length < n) return null;
  return last.reduce((sum, k) => sum + k.h - k.l, 0) / n || null;
}
