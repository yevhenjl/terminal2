import { z } from "zod";
import type { BybitDelta, BybitSnapshot } from "@/lib/book/bybit-book";

const level = z.tuple([z.string(), z.string()]);

const snapshot = z.object({
  u: z.number().int(), seq: z.number().int(), ts: z.number(),
  b: z.array(level), a: z.array(level),
}).loose();

/** The `result` of `/v5/market/full_orderbook` (PRD §2): only the fields the book reads. */
export function parseBybitSnapshot(result: unknown): BybitSnapshot {
  const s = snapshot.parse(result);
  return { u: s.u, seq: s.seq, ts: s.ts, b: s.b, a: s.a };
}

const deltaFrame = z.object({
  topic: z.string().startsWith("orderbook.full."),
  type: z.literal("delta"),
  ts: z.number(),
  data: z.object({ s: z.string(), b: z.array(level), a: z.array(level), u: z.number().int(), seq: z.number().int() }).loose(),
});

/** One `orderbook.full.{symbol}` message (deltas only, PRD §2), or null for anything else on the socket. */
export function parseBybitDelta(message: unknown, topic: string): BybitDelta | null {
  if (typeof message !== "object" || message === null || (message as { topic?: unknown }).topic !== topic) return null;
  const frame = deltaFrame.safeParse(message);
  if (!frame.success) return null;
  const { b, a, u, seq } = frame.data.data;
  return { u, seq, ts: frame.data.ts, b, a };
}
