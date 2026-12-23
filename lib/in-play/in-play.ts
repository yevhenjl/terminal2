import { DEFAULTS } from "@/config/defaults";
import type { InPlayRow } from "./events";

const CFG = DEFAULTS.inPlay;
const DAY_MS = 86_400_000;

export interface InPlayMarket {
  symbol: string;
  /** Listing time, ms; one that is not known passes, as in the Universe. */
  listedAt: number | undefined;
  /** Extremes of the rolling 24 h. */
  high24h: number;
  low24h: number;
  quoteVolume24h: number;
}

/**
 * «Монеты в игре» (PRD §10.8): the coins with the widest 24h range, high / low − 1. Range, turnover floor, age and length
 * of the list are the ones tested on history, so that the shares quoted above the list hold for it.
 */
export function inPlayRows(markets: readonly InPlayMarket[], now: number, funding8hPct: (symbol: string) => number | null): InPlayRow[] {
  return markets
    .filter((m) => m.quoteVolume24h >= CFG.minQuoteVol24h && m.low24h > 0 && m.high24h >= m.low24h
      && (m.listedAt === undefined || now - m.listedAt >= CFG.minListingDays * DAY_MS) && !CFG.exclude.includes(m.symbol))
    .map(({ symbol, high24h, low24h, quoteVolume24h }) => ({ symbol, rangePct: (high24h / low24h - 1) * 100, high24h, low24h, quoteVolume24h }))
    .sort((a, b) => b.rangePct - a.rangePct || a.symbol.localeCompare(b.symbol))
    .slice(0, CFG.showTop)
    .map((row) => ({ ...row, funding8hPct: funding8hPct(row.symbol) }));
}
