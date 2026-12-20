import { z } from "zod";
import { decimal } from "./zod";
import type { Candle, HtfTF, TF } from "@/lib/types";


/** `<symbol>@kline_<tf>` event (PRD §2). Unknown fields are ignored. */
const klineEvent = z.object({
  e: z.literal("kline"),
  E: z.number(),
  s: z.string(),
  k: z.object({
    t: z.number().int(), i: z.string(), x: z.boolean(), n: z.number().int(),
    o: decimal, h: decimal, l: decimal, c: decimal, v: decimal, q: decimal, Q: decimal,
  }),
});

export interface KlineUpdate { symbol: string; tf: string; candle: Candle; eventTime: number; }

function payloadOf(raw: unknown): unknown {
  // Combined streams wrap the payload in { stream, data }
  return typeof raw === "object" && raw !== null && "data" in raw ? (raw as { data: unknown }).data : raw;
}

function toUpdate(payload: unknown): KlineUpdate | null {
  const parsed = klineEvent.safeParse(payload);
  if (!parsed.success) return null;
  const { s, E, k } = parsed.data;
  return {
    symbol: s, tf: k.i, eventTime: E,
    candle: { t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, qv: k.q, takerBuyQv: k.Q,
      trades: k.n, closed: k.x },
  };
}

/** Normalises one kline event; returns null for any other message (pong, subscribe ack, errors). */
export function parseKlineEvent(raw: unknown): KlineUpdate | null {
  return toUpdate(payloadOf(raw));
}

export type KlineMessage =
  | { kind: "kline"; update: KlineUpdate }
  | { kind: "other" }
  | { kind: "invalid" };

/** Like `parseKlineEvent`, but tells a harmless non-kline frame from a kline event that failed validation. */
export function classifyKlineMessage(raw: unknown): KlineMessage {
  const payload = payloadOf(raw);
  const update = toUpdate(payload);
  if (update) return { kind: "kline", update };
  const isKline = typeof payload === "object" && payload !== null && (payload as { e?: unknown }).e === "kline";
  return isKline ? { kind: "invalid" } : { kind: "other" };
}

/** Stream name to SUBSCRIBE to on the `/market` route (PRD §2). */
export function klineStreamName(symbol: string, tf: TF | HtfTF): string {
  return `${symbol.toLowerCase()}@kline_${tf}`;
}
