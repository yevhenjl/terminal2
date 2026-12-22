import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import type { Hint } from "@/lib/types";
import { HINT_CATALOG, isHintRuleId } from "./rules";

const hint = z.object({
  id: z.string().min(1).max(200),
  ts: z.number(),
  symbol: z.string().regex(/^[A-Z0-9]{2,20}$/),
  tf: z.enum(["1m", "5m", "15m", "1h"]).optional(),
  ruleId: z.string(),
  severity: z.enum(["info", "warning", "critical"]),
  text: z.string(),
  candleTime: z.number().optional(),
  eventId: z.string().optional(),
  payload: z.record(z.string(), z.union([z.number(), z.string()])),
}) satisfies z.ZodType<Hint>;

/** The `hint` SSE event: a server Hint of any symbol; the page shows the ones of the symbol on its chart. */
export const hintEvent = z.object({ ts: z.number(), hint });
export type HintEvent = z.infer<typeof hintEvent>;

/** `POST /api/hints`: Hints of client rules only, the server writes its own. */
export const hintsBody = z.object({
  hints: z.array(hint.refine((h) => isHintRuleId(h.ruleId) && HINT_CATALOG[h.ruleId].scope === "client", "not a client rule"))
    .min(1).max(DEFAULTS.hints.saveBatchMax),
});
