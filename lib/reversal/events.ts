import { z } from "zod";
import type { PlanHistory, Reversal, ReversalComponents, ReversalPlan, Side } from "@/lib/types";
import type { Point } from "./leg";

/** The 1m candles of a Setup: «none» = no stream for it («нет 1m данных»), so it cannot reach «Триггер». */
export type OneMinuteState = "ok" | "loading" | "none";

/**
 * One Reversal Setup as the server sends it (PRD §10.7): `Reversal` of Appendix A with what the badge, the dashed level
 * and the plan card need on top. One per symbol. The browser never computes any of it (ADR-0002).
 */
export interface ReversalRow extends Reversal {
  /** Side of the trade: short after a rise («Истощение роста»), long after a drop. */
  side: Side;
  /** The leg behind it; B moves on with the price until the Trigger. */
  a: Point;
  b: Point;
  /** What a 1m close has to break; null until the 1m candles are in. */
  level: number | null;
  oneMinute: OneMinuteState;
  /** Components of E without data («нет данных»). */
  noData: (keyof ReversalComponents)[];
  /** When the Setup began; `ts` is when it entered its state. */
  since: number;
  /** When the price reached TP1 of the plan: from then on its stop stands at break-even. */
  tp1At: number | null;
  /** What made the Trigger: a 1m close beyond `level`, or a 5m sweep at the top (H22), which breaks no `level`. */
  trigger?: "break" | "sweep";
  /** What the backtest knows of such plans on this side; null without a run that fits the settings. */
  history: PlanHistory | null;
}

/** Why the server ended a plan without «Отмена»; `dropped`: no data for the symbol any more. */
export const PLAN_OUTCOMES = ["tp3", "breakEven", "timeStop", "expired", "dropped"] as const;
export type PlanOutcome = (typeof PLAN_OUTCOMES)[number];

/**
 * A plan that is over, on show for as long as a cancelled one. Apart from the rows: the way back is often a leg of its
 * own, and its Setup takes the symbol's row in the very second the plan ends.
 */
export interface EndedPlan {
  /** Id of its Setup. */
  id: string;
  symbol: string;
  /** When it ended. */
  ts: number;
  outcome: PlanOutcome;
  plan: ReversalPlan;
}

/** SSE `reversal`: the Setups that changed, and the symbols that have none any more. */
export interface ReversalEvent {
  ts: number;
  rows: ReversalRow[];
  removed: string[];
  /** Every ended plan on show; sent when that list changed. */
  endedPlans?: EndedPlan[];
}

const point = z.object({ t: z.number(), price: z.number() });
const three = z.tuple([z.number(), z.number(), z.number()]);
const side = z.enum(["long", "short"]);
const COMPONENT = ["vwap", "ema", "climax", "flow", "oiFunding", "liq", "level", "candle", "btc"] as const;

const plan = z.object({
  side, entry: z.number(), sl: z.number(), tp: three, rrNet: three, sizeQty: z.number(), sizeUsdt: z.number(),
  riskUsdt: z.number(), timeStopBars: z.number(), wideStop: z.boolean(), anchorA: point, anchorB: point, entryT: z.number(), atr: z.number(), atr1m: z.number().nullable().optional(),
  costs: z.object({ feeBps: z.number(), spreadBps: z.number().nullable(), slippageBps: z.number() }),
});

export const reversalRow = z.object({
  id: z.string(),
  ts: z.number(),
  symbol: z.string(),
  state: z.enum(["trendAlive", "exhaustion", "trigger", "cancelled"]),
  e: z.number(),
  components: z.partialRecord(z.enum(COMPONENT), z.number()),
  plan: plan.optional(),
  reasons: z.array(z.string()),
  calibrated: z.boolean(),
  side,
  a: point,
  b: point,
  level: z.number().nullable(),
  oneMinute: z.enum(["ok", "loading", "none"]),
  noData: z.array(z.enum(COMPONENT)),
  since: z.number(),
  // a journal line from before the page heard of TP1 has it in the memo (`reversalLine`)
  tp1At: z.number().nullable().default(null),
  trigger: z.enum(["break", "sweep"]).optional(),
  history: z.object({ n: z.number(), tp1Share: z.number(), expectancyR: z.number(), seR: z.number().nullable() }).nullable().default(null),
}) satisfies z.ZodType<ReversalRow>;

export const endedPlan = z.object({
  id: z.string(), symbol: z.string(), ts: z.number(), outcome: z.enum(PLAN_OUTCOMES), plan,
}) satisfies z.ZodType<EndedPlan>;

export const reversalEvent = z.object({
  ts: z.number(), rows: z.array(reversalRow), removed: z.array(z.string()), endedPlans: z.array(endedPlan).optional(),
}) satisfies z.ZodType<ReversalEvent>;
