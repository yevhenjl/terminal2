import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";

/** funding8h = rate · toH / fundingIntervalHours (PRD §2; every funding threshold in the PRD is per 8 h). */
export function normalizeFunding8h(rate: number, intervalH: number): number {
  if (!(intervalH > 0)) throw new Error(`funding interval must be positive, got ${intervalH}`);
  return (rate * DEFAULTS.funding.normalize.toH) / intervalH;
}

// Rows with an unusable interval are dropped one by one, so one bad record cannot hide the rest
const fundingInfoRows = z.array(z.object({ symbol: z.string(), fundingIntervalHours: z.unknown() }).loose());
const interval = z.number().positive();

/** `GET /fapi/v1/fundingInfo`: funding interval in hours per symbol that deviates from the default. */
export function parseFundingInfo(raw: unknown): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of fundingInfoRows.parse(raw)) {
    const hours = interval.safeParse(row.fundingIntervalHours);
    if (hours.success) out.set(row.symbol, hours.data);
  }
  return out;
}

/** Symbols without a `fundingInfo` record are 8-hour symbols (PRD §2). */
export function fundingIntervalHours(info: ReadonlyMap<string, number>, symbol: string): number {
  return info.get(symbol) ?? DEFAULTS.funding.normalize.defaultIntervalH;
}
