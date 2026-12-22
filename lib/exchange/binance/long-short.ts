import { z } from "zod";
import { decimal } from "./zod";

const rows = z.array(z.object({ longShortRatio: decimal, timestamp: z.number().int() }));

/** Newest row of `/futures/data/globalLongShortAccountRatio`: accounts long / accounts short; null when Binance has none. */
export function parseLongShortRatio(raw: unknown): { ratio: number; ts: number } | null {
  const newest = rows.parse(raw).sort((a, b) => a.timestamp - b.timestamp).at(-1);
  return newest ? { ratio: newest.longShortRatio, ts: newest.timestamp } : null;
}
