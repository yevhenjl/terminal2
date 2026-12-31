// Breakouts confirmed by the same 15m candle: one move of the market told once for every coin (`.scratch/arena-recommendations/RESULTS.md`).

import { DEFAULTS } from "@/config/defaults";
import type { BreakoutRow } from "@/lib/screener/events";

const { minCoins } = DEFAULTS.screener.breakoutPack;
const M15_MS = 15 * 60_000;

export interface BreakoutPack {
  /** Close of the candle that confirmed them, ms. */
  t: number;
  rows: BreakoutRow[];
}

/** The rows of one tab, in their order: those that broke out on their own, and the packs, newest first. */
export function splitPacks(rows: readonly BreakoutRow[]): { own: BreakoutRow[]; packs: BreakoutPack[] } {
  const byCandle = new Map<number, BreakoutRow[]>();
  for (const row of rows) {
    if (row.state !== "confirmed") continue;
    const t = Math.floor(row.stateSince / M15_MS) * M15_MS; // told right after the candle closed
    byCandle.set(t, [...(byCandle.get(t) ?? []), row]);
  }
  const packs = [...byCandle].filter(([, pack]) => pack.length >= minCoins).sort(([a], [b]) => b - a).map(([t, pack]) => ({ t, rows: pack }));
  const packed = new Set(packs.flatMap((pack) => pack.rows));
  return { own: rows.filter((row) => !packed.has(row)), packs };
}
