import { z } from "zod";

const minute = {
  /** Open time of the minute, exchange ms. */
  t: z.number(),
  /** Whose positions were liquidated. */
  side: z.enum(["long", "short"]),
  /** Sum of the minute so far, USDT. A lower bound: Binance sends one liquidation per symbol and second (PRD §2). */
  usdt: z.number(),
  /** Liquidation orders in the sum. */
  count: z.number(),
};

const liquidationMinute = z.object(minute);
const symbolMinute = z.object({ symbol: z.string(), ...minute });

/** Liquidations of one symbol, minute and side. */
export type LiquidationMinute = z.infer<typeof liquidationMinute>;
export type SymbolLiquidationMinute = z.infer<typeof symbolMinute>;

/**
 * The `liquidations` SSE event: the minutes that grew in the last second, for every symbol. Each row is the minute's
 * whole total, not an increment, so a repeated or late row does no harm.
 */
export const liquidationsEvent = z.object({ ts: z.number(), rows: z.array(symbolMinute) });
export type LiquidationsEvent = z.infer<typeof liquidationsEvent>;

/** `GET /api/liquidations?symbol=`: the stored minutes of one symbol, oldest first. */
export const liquidationsResponse = z.object({ minutes: z.array(liquidationMinute) });
