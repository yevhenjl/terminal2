import { z } from "zod";
import type { Reversal, ReversalComponents, Side } from "@/lib/types";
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
}

/** SSE `reversal`: the Setups that changed, and the symbols that have none any more. */
export interface ReversalEvent {
  ts: number;
  rows: ReversalRow[];
  removed: string[];
}

const point = z.object({ t: z.number(), price: z.number() });
const three = z.tuple([z.number(), z.number(), z.number()]);
const side = z.enum(["long", "short"]);
const COMPONENT = ["vwap", "ema", "climax", "flow", "oiFunding", "liq", "level", "candle", "btc"] as const;

const plan = z.object({
  side, entry: z.number(), sl: z.number(), tp: three, rrNet: three, sizeQty: z.number(), sizeUsdt: z.number(),
  riskUsdt: z.number(), timeStopBars: z.number(), wideStop: z.boolean(), anchorA: point, anchorB: point, entryT: z.number(), atr: z.number(),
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
}) satisfies z.ZodType<ReversalRow>;

export const reversalEvent = z.object({ ts: z.number(), rows: z.array(reversalRow), removed: z.array(z.string()) }) satisfies z.ZodType<ReversalEvent>;
