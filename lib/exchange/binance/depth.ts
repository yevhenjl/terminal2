import { z } from "zod";
import type { BinanceDepthEvent, BinanceSnapshot } from "@/lib/book/binance-book";

const level = z.tuple([z.string(), z.string()]);

const snapshot = z.object({
  lastUpdateId: z.number().int(),
  E: z.number().optional(),
  T: z.number().optional(),
  bids: z.array(level),
  asks: z.array(level),
}).loose();

/**
 * `GET /fapi/v1/depth` or `/fapi/v1/rpiDepth` (limit 1000, PRD §2): only the fields the book reads, plus `raw`, the
 * same fields in Binance's own names (what `/api/depth` passes on).
 */
export function parseBinanceSnapshot(body: unknown): BinanceSnapshot & { raw: { lastUpdateId: number; E?: number; T?: number; bids: [string, string][]; asks: [string, string][] } } {
  const s = snapshot.parse(body);
  return {
    lastUpdateId: s.lastUpdateId, ts: s.T ?? s.E ?? 0, bids: s.bids, asks: s.asks,
    raw: { lastUpdateId: s.lastUpdateId, E: s.E, T: s.T, bids: s.bids, asks: s.asks },
  };
}

const event = z.object({
  e: z.literal("depthUpdate"),
  E: z.number(),
  T: z.number().optional(),
  U: z.number().int(),
  u: z.number().int(),
  pu: z.number().int(),
  b: z.array(level),
  a: z.array(level),
}).loose();

/**
 * One message of the combined `/public/stream` socket for `stream` (`<symbol>@depth@100ms` or
 * `<symbol>@rpiDepth@500ms`): `{ stream, data: depthUpdate }`. Null for anything else on the socket.
 */
export function parseBinanceDepthMessage(message: unknown, stream: string): BinanceDepthEvent | null {
  if (typeof message !== "object" || message === null || (message as { stream?: unknown }).stream !== stream) return null;
  const parsed = event.safeParse((message as { data?: unknown }).data);
  if (!parsed.success) return null;
  const { U, u, pu, b, a, E, T } = parsed.data;
  return { U, u, pu, ts: T ?? E, b, a };
}
