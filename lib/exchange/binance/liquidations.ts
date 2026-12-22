import { z } from "zod";
import type { Side } from "@/lib/types";
import { decimal } from "./zod";

/** Liquidation orders of the whole market on `/market` (PRD §2): at most one, the largest, per symbol and second. */
export const ALL_LIQUIDATIONS = "!forceOrder@arr";

export interface Liquidation {
  symbol: string;
  /** Whose positions were liquidated: a SELL order closes longs, a BUY order closes shorts. */
  side: Side;
  /** Filled part of the order at its average price, USDT. */
  usdt: number;
  /** Order trade time, exchange ms. */
  time: number;
}

const forceOrder = z.object({
  e: z.literal("forceOrder"),
  o: z.object({
    s: z.string(), S: z.enum(["BUY", "SELL"]), ap: decimal, z: decimal, T: z.number(),
    // symbol type since the merge of the COIN-M streams into this endpoint: 1 = USDⓈ-M, 2 = COIN-M
    st: z.number().optional(),
  }),
});

/**
 * One `!forceOrder@arr` message. Despite the `@arr` it is a single object, not an array. Null for the other streams of
 * the socket, for COIN-M contracts (their quantity is in contracts, not coins) and for an order with nothing filled;
 * "invalid" for a liquidation message in an unknown shape, so a changed payload does not read as a calm market.
 */
export function parseLiquidation(raw: unknown): Liquidation | "invalid" | null {
  // every message of the socket comes through here: the whole-market arrays are turned away before zod sees them
  if (typeof raw !== "object" || raw === null || (raw as { e?: unknown }).e !== "forceOrder") return null;
  const parsed = forceOrder.safeParse(raw);
  if (!parsed.success) return "invalid";
  if (parsed.data.o.st === 2) return null;
  const { s, S, ap, z: filled, T } = parsed.data.o;
  const usdt = ap * filled;
  if (!(usdt > 0)) return null;
  return { symbol: s, side: S === "SELL" ? "long" : "short", usdt, time: T };
}
