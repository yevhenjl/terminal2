import { z } from "zod";

const level = z.object({
  price: z.number(),
  /** From the last price, percent. */
  pct: z.number(),
  tf: z.enum(["4h", "1d"]),
  strength: z.number(),
});
export type PumpLevel = z.infer<typeof level>;

const unlock = z.object({
  /** The expected day, its 00:00 UTC, ms. */
  ts: z.number(),
  /** Percent of the circulating supply: of this unlock when dated, of the last one when estimated; null when unknown. */
  sharePct: z.number().nullable(),
  /** The date is calculated from the coin's rhythm; false when it was written down in `data/unlocks.csv`. */
  estimated: z.boolean(),
});
export type PumpUnlock = z.infer<typeof unlock>;

const row = z.object({
  symbol: z.string(),
  /** At least 3 pumps of 50% and more, and hardly any tie to BTC: these are listed first. */
  strong: z.boolean(),
  /** Share of like cases in which a pump / a fall of 25% followed within 7 days, 0–1; null without a forecast. */
  pumpShare: z.number().nullable(),
  dumpShare: z.number().nullable(),
  calm: z.boolean(),
  /** Pumps of the last year: all, and those of 50% and more. */
  pumps: z.number(),
  bigPumps: z.number(),
  /** Correlation of the daily returns with BTC's; null with too few days. */
  corr: z.number().nullable(),
  sincePumpDays: z.number(),
  change7dPct: z.number().nullable(),
  /** Mean daily futures turnover of 7 days to that of the 30 days before; null for a coin younger than that. */
  volumeGrowth: z.number().nullable(),
  quoteVolume24h: z.number(),
  price: z.number(),
  support: level.nullable(),
  resistance: level.nullable(),
  /** The next unlock, when it is near and its date is known or can be estimated. */
  unlock: unlock.nullable(),
});
export type PumpRow = z.infer<typeof row>;

/** `GET /api/pumps`. */
export const pumpList = z.object({
  /** Close of the last hourly candle the list was made from, ms; 0 before the first list. */
  ts: z.number(),
  rows: z.array(row),
  /** Coins whose year of candles is loaded / all of them. */
  loaded: z.number(),
  total: z.number(),
  /** Loaded coins without the newest hours: their load failed or they stopped trading. They are not in the rows. */
  leftOut: z.number(),
});
export type PumpList = z.infer<typeof pumpList>;
