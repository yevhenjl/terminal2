// What is lost if every stop is hit at once: the plans of «Журнал» that go on, and the one on the chart. The sum is arithmetic; that
// stops of one side do come together, and that beta tells which ones, is measured (.scratch/total-risk/RESULTS.md). Pure.

import { DEFAULTS } from "@/config/defaults";
import type { CheckLevel } from "@/lib/reversal/trade-check";
import type { Side } from "@/lib/types";
import { isOver, type JournalTrade } from "./trade";

const CFG = DEFAULTS.trades.openRisk;
const EPS = 1e-9;

export interface OpenPlan {
  side: Side;
  /** Lost at its stop with the size of the card, costs included, USDT. */
  riskUsdt: number;
  /** β of the coin to BTC; null = unknown. */
  beta: number | null;
}

/** Answer of `GET /api/trades?open=1&symbol=`: `beta` is that of the symbol. */
export interface OpenPlansResponse { open: OpenPlan[]; beta: number | null }

/**
 * The plans whose stop can still lose: a limit order that waits is one of them, a plan past TP1 is not, its stop stands at break-even.
 * `riskUsdt`: the setting, for records from before the risk was kept with them.
 */
export function openPlans(trades: readonly JournalTrade[], betas: Readonly<Record<string, number>>, riskUsdt: number): OpenPlan[] {
  return trades.filter((t) => !isOver(t) && t.exits.length === 0).map((t) => ({ side: t.side, riskUsdt: t.riskUsdt ?? riskUsdt, beta: betas[t.symbol] ?? null }));
}

export interface TotalRisk {
  level: CheckLevel;
  usdt: number;
  /** Of the deposit; null when that is not set. */
  share: number | null;
  plans: number;
  /** Plans that are a bet on the rise of BTC, and on its fall. */
  up: number;
  down: number;
  /** Plans on coins whose β is not known: they may be such bets too. */
  unknown: number;
}

export function totalRisk(plans: readonly OpenPlan[], depositUsdt: number): TotalRisk {
  const usdt = plans.reduce((sum, p) => sum + p.riskUsdt, 0);
  const share = depositUsdt > 0 ? usdt / depositUsdt : null;
  const withBtc = (d: number) => plans.filter(({ side, beta }) => beta !== null && (side === "long" ? d : -d) * beta >= CFG.btcBeta - EPS).length;
  return {
    level: share === null ? "warn" : share <= CFG.ok + EPS ? "ok" : share <= CFG.warn + EPS ? "warn" : "bad",
    usdt, share, plans: plans.length, up: withBtc(1), down: withBtc(-1), unknown: plans.filter((p) => p.beta === null).length,
  };
}

/** «−50 USDT, 25% депозита». */
export function lossText({ usdt, share }: Pick<TotalRisk, "usdt" | "share">): string {
  const short = (x: number) => Number(x.toFixed(1));
  const loss = `−${short(usdt)} USDT`;
  return share === null ? `${loss}, депозит не задан` : `${loss}, ${short(share * 100)}% депозита`;
}

/** The same with how many plans it is, how many of them go one way with BTC when that is more than one, and for how many that is not known. */
export function riskText(risk: TotalRisk): string {
  const { plans, up, down, unknown } = risk;
  const ways = [up > 0 && `${up} за рост`, down > 0 && `${down} за падение`].filter((s) => s !== false);
  const btc = Math.max(up, down) > 1 ? `, ${[`${ways[0]} BTC`, ...ways.slice(1)].join(", ")}` : "";
  const rest = plans > 1 && unknown > 0 ? `, у ${unknown} связь с BTC неизвестна` : "";
  return `${lossText(risk)} (${plans} ${plansWord(plans)}${btc}${rest})`;
}

function plansWord(n: number): string {
  const [ten, hundred] = [n % 10, n % 100];
  if (hundred >= 11 && hundred <= 14) return "планов";
  return ten === 1 ? "план" : ten >= 2 && ten <= 4 ? "плана" : "планов";
}
