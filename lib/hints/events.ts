import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { TIMEFRAMES } from "@/lib/chart/timeframes";
import type { Hint } from "@/lib/types";
import { HINT_CATALOG, isHintRuleId } from "./rules";

const hint = z.object({
  id: z.string().min(1).max(200),
  ts: z.number().int(),
  // not only Latin letters: Binance lists symbols like 龙虾USDT, and one refused Hint would lose its whole event
  symbol: z.string().min(1).max(30),
  tf: z.enum(TIMEFRAMES).optional(),
  ruleId: z.string(),
  severity: z.enum(["info", "warning", "critical"]),
  text: z.string().max(200),
  candleTime: z.number().optional(),
  eventId: z.string().max(200).optional(),
  payload: z.record(z.string().max(40), z.union([z.number(), z.string().max(100)])).refine((p) => Object.keys(p).length <= 20, "payload too large"),
}) satisfies z.ZodType<Hint>;

/**
 * The `hint` SSE event: the server Hints of one second, of any symbol; the page shows the ones of the symbol on its
 * chart. One event for all of them: a market-wide move raises dozens at once, and a client with too many unread events
 * is cut off (`lib/server/stream.ts`). `ended`: ids of critical rule Hints whose condition is over, so their cards go
 * (PRD §11.1); the other cards run out on their own.
 */
export const hintEvent = z.object({ ts: z.number(), hints: z.array(hint), ended: z.array(z.string()).default([]) });
export type HintEvent = z.infer<typeof hintEvent>;

/** `POST /api/hints`: Hints of client rules only, the server writes its own; the id must be the rule's, so none can take a server Hint's place. */
export const hintsBody = z.object({
  hints: z.array(hint.refine((h) => isHintRuleId(h.ruleId) && HINT_CATALOG[h.ruleId].scope === "client" && h.id.startsWith(`${h.ruleId}:`), "not a client rule"))
    .min(1).max(DEFAULTS.hints.saveBatchMax),
});
