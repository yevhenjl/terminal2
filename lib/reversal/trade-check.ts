// «Проверка» of a Trade Plan: what is wrong with a trade whatever the price does next. The stop inside the noise of the 1m
// candles, a coin whose price jumps over stops, an isolated liquidation before the stop, costs that eat the risk, a TP1 that is
// reached often and pays little. Pure; it warns and forbids nothing, and what is not known is never shown as fine.

import { DEFAULTS } from "@/config/defaults";
import { plainPrice } from "@/lib/chart/price-format";
import type { Candle, ReversalPlan, Side } from "@/lib/types";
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
  /** The sharpest minute of the day against the trade (null = unknown), and a fill past the stop as such coins have: from which price on, and what is lost then. */
  jump: { level: CheckLevel; worst: number | null; price: number; lossUsdt: number };
  /** Isolated margin: the highest leverage that is not liquidated before the stop, and the one the deposit needs. */
  margin: { level: CheckLevel; safe: number | null; needed: number | null };
  /** Costs as a share of the way to the stop, and the share of wins that pays them with a take as far as the stop. */
  costs: { level: CheckLevel; share: number; hitRate: number };
  /** The share of trades that has to reach TP1 before the stop to pay the costs, and the share of random entries that does. */
  tp1: { level: CheckLevel; needed: number; chance: number };
}

type CheckedPlan = Pick<ReversalPlan, "side" | "entry" | "sl" | "tp" | "sizeQty" | "sizeUsdt" | "riskUsdt" | "costs" | "atr1m">;

/** `worst`: what `worstMinute` says of the coin. */
export function checkTrade(
  plan: CheckedPlan,
  { tiers, depositUsdt, worst }: { tiers: readonly MarginTier[] | null; depositUsdt: number; worst: number | null },
): TradeChecks {
  const { side, entry, sl, tp } = plan;
  const stop = Math.abs(sl - entry);
  const costs = costShare(plan.costs) * entry / stop;
  return {
    noise: noiseOf(plan, stop), jump: jumpOf(plan, worst), margin: marginOf(plan, stop / entry, tiers, depositUsdt), costs: costsOf(costs),
    tp1: tp1Of((side === "long" ? 1 : -1) * (tp[0] - entry) / stop, costs),
  };
}

function noiseOf(plan: CheckedPlan, stop: number): TradeChecks["noise"] {
  const { side, entry, atr1m } = plan;
  if (!atr1m) return { level: "warn", ratio: null, quietFrom: null };
  const ratio = stop / atr1m;
  return { level: atLeast(ratio, CFG.noise), ratio, quietFrom: awayFromEntry(plan, entry + (side === "long" ? -1 : 1) * CFG.noise.ok * atr1m) };
}

/** Red from where the jump doubles what is at risk: a near stop makes a large position, and the jump is as long for it. */
function jumpOf(plan: CheckedPlan, worst: number | null): TradeChecks["jump"] {
  const { side, sl, sizeQty, riskUsdt } = plan;
  const past = CFG.jump.past * sl;
  const more = sizeQty * past;
  return {
    level: worst !== null && worst < CFG.jump.minute - EPS ? "ok" : worst !== null && more >= riskUsdt - EPS ? "bad" : "warn",
    worst, price: awayFromEntry(plan, sl + (side === "long" ? -1 : 1) * past), lossUsdt: riskUsdt + more,
  };
}

/** With as many decimals as the plan's own prices, rounded away from the entry. */
function awayFromEntry({ side, entry, sl, tp }: CheckedPlan, price: number): number {
  const scale = 10 ** Math.max(...[entry, sl, ...tp].map((p) => (plainPrice(p).split(".")[1] ?? "").length));
  return (side === "long" ? Math.floor(price * scale + EPS * scale) : Math.ceil(price * scale - EPS * scale)) / scale;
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

/**
 * The longest way from the open against the trade among the 1m candles of the 24 hours before `t`, as a share of the price;
 * null when some of them are missing. Coins that had one of 1% are those whose stops are jumped over.
 */
export function worstMinute(minutes: readonly Candle[], t: number, side: Side): number | null {
  const n = CFG.jump.candles;
  const last = minutes.filter((k) => k.t + MIN_MS <= t && k.t >= t - (n + 1) * MIN_MS).slice(-n);
  if (last.length < n) return null;
  return Math.max(...last.map((k) => (side === "long" ? k.o - k.l : k.h - k.o) / k.o));
}
