import { DEFAULTS } from "@/config/defaults";
import { turnoverThreshold } from "@/lib/tape/tape";
import type { Side } from "@/lib/types";

/**
 * `liq.cascade` (PRD §8, the one definition for hint H11 and the Reversal Setup): liquidations of one side within
 * `windowSec` (1 minute) are a cascade from max(100 000 USDT; 0.5 × the symbol's average 1m turnover over the last hour).
 * Null while the turnover is unknown: the floor alone would call an ordinary minute of BTC a cascade.
 */
export function cascadeThreshold(qvPerMin: number | null): number | null {
  return qvPerMin === null ? null : turnoverThreshold(DEFAULTS.liq.cascade, qvPerMin);
}

const NONE: Readonly<Record<Side, number>> = { long: 0, short: 0 };

/**
 * Liquidations of the last `windowSec` per symbol and side. Counted from the second they arrived in, not from their own
 * time, so a replayed recording works too.
 */
export class LiquidationWindow {
  private incoming: { symbol: string; side: Side; usdt: number }[] = [];
  private readonly bySymbol = new Map<string, { at: number; side: Side; usdt: number }[]>();

  add(symbol: string, side: Side, usdt: number): void {
    this.incoming.push({ symbol, side, usdt });
  }

  /** Once a second: takes in what arrived since and lets go of what is a full window old. */
  advance(nowMs: number): void {
    for (const { symbol, side, usdt } of this.incoming) {
      const list = this.bySymbol.get(symbol) ?? [];
      list.push({ at: nowMs, side, usdt });
      this.bySymbol.set(symbol, list);
    }
    this.incoming = [];
    const from = nowMs - DEFAULTS.liq.cascade.windowSec * 1000;
    for (const [symbol, list] of this.bySymbol) {
      const kept = list.filter((l) => l.at > from);
      if (kept.length === 0) this.bySymbol.delete(symbol);
      else if (kept.length < list.length) this.bySymbol.set(symbol, kept);
    }
  }

  sums(symbol: string): Readonly<Record<Side, number>> {
    const list = this.bySymbol.get(symbol);
    if (!list) return NONE;
    const sums = { long: 0, short: 0 };
    for (const { side, usdt } of list) sums[side] += usdt;
    return sums;
  }
}
