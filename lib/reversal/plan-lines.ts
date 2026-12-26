// What the page does with a plan it received (PRD §10.7 «Отображение на основном графике»): the trader's own stop and
// takes, the «лимитом» entry, the leverage. The numbers come from the plan's pure functions; the state and E are the
// server's alone (ADR-0002).

import { DEFAULTS } from "@/config/defaults";
import type { Wall } from "@/lib/book/walls";
import { plainPrice } from "@/lib/chart/price-format";
import { roundToTick } from "@/lib/fib/levels";
import type { ReversalPlan, Side } from "@/lib/types";
import type { ReversalRow } from "./events";
import type { Point } from "./leg";
import { breakEven, replan } from "./plan";

const CFG = DEFAULTS.reversal;
const MIN_MS = 60_000;

/** What the chart needs of a plan: a Reversal Setup of the server, or a plan of the manual calculator. */
export type ChartPlan = Pick<ReversalRow, "id" | "symbol" | "state" | "plan" | "level" | "b" | "tp1At"> & { manual?: boolean };

/** A line of the plan that can be dragged. */
export const PLAN_LINES = ["sl", "tp1", "tp2", "tp3"] as const;
export type PlanLine = (typeof PLAN_LINES)[number];

/** The lines that this plan has: with one take there is nothing to tell TP2 and TP3 by. */
export const planLines = ({ exit }: Pick<ReversalPlan, "exit">): readonly PlanLine[] => (exit === "single" ? ["sl", "tp1"] : PLAN_LINES);

export type PlanLevels = Pick<ReversalPlan, "sl" | "tp">;

export const linePrice = ({ sl, tp }: PlanLevels, line: PlanLine): number => (line === "sl" ? sl : tp[PLAN_LINES.indexOf(line) - 1]);

/**
 * The levels with one line dragged to `price`: on the tick, the stop at least a tick on the losing side of the entry, the
 * takes at least one on the winning side and in their order (two may share a price). An only take moves as a whole.
 */
export function dragLine({ side, entry, sl, tp, exit }: Pick<ReversalPlan, "side" | "entry" | "sl" | "tp" | "exit">, line: PlanLine, price: number, tickSize: string): PlanLevels {
  const d = side === "long" ? 1 : -1;
  const tick = Number(tickSize);
  const at = (p: number) => roundToTick(p, tickSize);
  const further = (p: number, q: number) => (d * (p - q) > 0 ? p : q);
  const nearer = (p: number, q: number) => (d * (p - q) > 0 ? q : p);
  // a price is above zero whatever the pointer says
  const wanted = Math.max(at(price), tick);
  if (line === "sl") return { sl: at(nearer(wanted, entry - d * tick)), tp };
  if (exit === "single") {
    const take = at(further(wanted, entry + d * tick));
    return { sl, tp: [take, take, take] };
  }
  const i = PLAN_LINES.indexOf(line) - 1;
  const from = i === 0 ? entry + d * tick : tp[i - 1];
  const next = further(wanted, from);
  const out: [number, number, number] = [...tp];
  out[i] = at(i < 2 ? nearer(next, tp[i + 1]) : next);
  return { sl, tp: out };
}

/**
 * The take to drag of those that stand at the price of `line`: the furthest one away from the entry, the nearest one
 * towards it. The others would only be held by their neighbours.
 */
export function takeToDrag(levels: PlanLevels & Pick<ReversalPlan, "exit">, line: PlanLine, away: boolean): PlanLine {
  if (line === "sl" || levels.exit === "single") return line;
  const shared = PLAN_LINES.filter((other) => other !== "sl" && linePrice(levels, other) === linePrice(levels, line));
  return shared.at(away ? -1 : 0) ?? line;
}

export const sameLevels = (p: PlanLevels, q: PlanLevels): boolean => PLAN_LINES.every((line) => linePrice(p, line) === linePrice(q, line));

/**
 * «Лимитом» (PRD §10.7): a better entry at a retest of the broken level, when that is within 0.3·ATR₅ of the market one.
 * It is dropped 3 minutes after the Trigger. Null when the level is further, was not broken (a sweep, H22) or lies past the
 * stop that the trader has moved.
 */
export function limitEntry(plan: ReversalPlan, level: number | null): { plan: ReversalPlan; until: number } | null {
  if (level === null) return null;
  const better = (plan.side === "short" ? 1 : -1) * (level - plan.entry);
  if (better <= 0 || better > CFG.limitEntry.maxAtr * plan.atr || better >= Math.abs(plan.sl - plan.entry)) return null;
  return { plan: replan(plan, { entry: level }), until: plan.entryT + CFG.limitEntry.bars * MIN_MS };
}

/** Where the stop goes after TP1, with as many decimals as the plan's own prices. */
export function breakEvenPrice(plan: ReversalPlan): number {
  const digits = Math.max(...[plan.entry, plan.sl, ...plan.tp].map((p) => (plainPrice(p).split(".")[1] ?? "").length));
  return Number(breakEven(plan).toFixed(digits));
}

/** The least whole leverage that lets the deposit carry the position; null without a deposit. */
export const minLeverage = ({ sizeUsdt }: Pick<ReversalPlan, "sizeUsdt">, depositUsdt: number): number | null =>
  (depositUsdt > 0 ? Math.max(1, Math.ceil(sizeUsdt / depositUsdt)) : null);

/** The two largest confirmed Walls past B, on the side of the stop. Context only: they have no weight in E (ADR-0002). */
export function wallsBeyond(walls: readonly Wall[], side: Side, b: Point): Wall[] {
  return walls
    .filter((w) => w.confirmed && (side === "short" ? w.side === "ask" && w.to > b.price : w.side === "bid" && w.from < b.price))
    .sort((p, q) => q.usdt - p.usdt)
    .slice(0, 2);
}

/** The trader's own levels by the id of the Setup, for as long as the page is open. The server judges its own plan. */
export class PlanEdits {
  private readonly edits = new Map<string, PlanLevels>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get(id: string): PlanLevels | null {
    return this.edits.get(id) ?? null;
  }

  /** Null puts the server's own levels back. */
  set(id: string, levels: PlanLevels | null): void {
    if (levels) this.edits.set(id, levels);
    else if (!this.edits.delete(id)) return;
    for (const listener of this.listeners) listener();
  }

  /** The plan as the trader has it. */
  apply({ id, plan }: { id: string; plan?: ReversalPlan }): ReversalPlan | null {
    const levels = this.get(id);
    return plan ? (levels ? replan(plan, levels) : plan) : null;
  }
}
