import { z } from "zod";
import { TIMEFRAMES } from "@/lib/chart/timeframes";
import { symbolSchema } from "@/lib/exchange/symbol";
import type { PriceAlert, Side } from "@/lib/types";

const kind = z.enum(["crossUp", "crossDown", "cross"]);
const trigger = z.enum(["tick", "close"]);
const tf = z.enum(TIMEFRAMES);
const side = z.enum(["long", "short"]);
const price = z.number().positive();
const note = z.string().max(200);

const priceAlert = z.object({
  id: z.string(), symbol: z.string(), kind, trigger, tf: tf.optional(), repeat: z.boolean(), price: z.number(), note: z.string().optional(),
  createdTs: z.number(), firedTs: z.number().optional(), active: z.boolean(),
}) satisfies z.ZodType<PriceAlert>;

/** The Market Event of a Price Alert, sent as the `alert` SSE event (PRD §10.5). */
export interface AlertFiring {
  /** Exchange time, ms. */
  ts: number;
  id: string;
  /** As it is after firing: `firedTs` set, a one-shot one no longer active. */
  alert: PriceAlert;
  /** `long`: the price crossed the level upwards. */
  side: Side;
  /** The price (the close, for `trigger: "close"`) that crossed. */
  price: number;
  /** Open time of the candle that closed beyond the level. */
  candleTime?: number;
}
export const alertFiring = z.object({
  ts: z.number(), id: z.string(), alert: priceAlert, side, price: z.number(), candleTime: z.number().optional(),
}) satisfies z.ZodType<AlertFiring>;

/** `alerts`: every active alert, after each change of the set or of one of them. */
export const alertsEvent = z.object({ ts: z.number(), alerts: z.array(priceAlert) });
export type AlertsEvent = z.infer<typeof alertsEvent>;

/** What the `snapshot` says about alerts: the active ones, and what fired lately, for a page that was not there. */
export const alertsSnapshot = { alerts: z.array(priceAlert).default([]), firings: z.array(alertFiring).default([]) };

/** The price the page shows: it tells which side of the level the alert starts on. The server's own is up to a second old. */
const seen = price.optional();
const input = z.object({ symbol: symbolSchema, price, kind, trigger, tf: tf.optional(), repeat: z.boolean(), note: note.optional() });
/** `POST /api/alerts`. */
export const newAlert = input.extend({ seen }).refine((a) => a.trigger === "tick" || a.tf !== undefined, { path: ["tf"], message: "tf is required for trigger «close»" });
export type NewAlert = z.infer<typeof newAlert>;

const change = input.omit({ symbol: true }).extend({ active: z.boolean() }).partial();
export type AlertChange = z.infer<typeof change>;

/** The browser saw the crossing first (`@aggTrade`). `after`: the alert's `firedTs` it knew, 0 for none; `level`: its price. */
const report = z.object({ after: z.number(), level: price, side, price });
export type FiringReport = z.infer<typeof report>;

/** `PATCH /api/alerts`: a change of the alert, or the browser's report that it fired. */
export const alertPatch = z.union([
  z.object({ id: z.string(), fired: report }),
  change.extend({ id: z.string(), seen }).strict(), // so a malformed `fired` is refused, not dropped
]);

export const alertsResponse = z.object({ alerts: z.array(priceAlert) });
export const alertResponse = z.object({ alert: priceAlert });
