import { DEFAULTS } from "@/config/defaults";

const CFG = DEFAULTS.screener.universe;
const DAY_MS = 86_400_000;

/**
 * Membership of the Universe (PRD §10.1) beyond the list itself: 24h turnover ≥ 20M and listed ≥ 3 days; a listing date
 * that is not known passes. Shared by the screener and the backtest.
 */
export const inUniverse = (turnover24h: number, listedAt: number | undefined, nowMs: number): boolean =>
  turnover24h >= CFG.minQuoteVol24h && (listedAt === undefined || nowMs - listedAt >= CFG.minListingDays * DAY_MS);
