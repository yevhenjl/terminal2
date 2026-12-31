// How long the side d of a coin has held, and how often it changed: in the snapshots of 24–31 December 2026 45% of the sides lasted
// less than 15 minutes, and none of it told where the price went (`.scratch/arena-recommendations/RESULTS.md`).

import type { Side } from "@/lib/types";

const HOUR_MS = 3_600_000;

export interface SideAge {
  /** Since when the coin is rated for this side, ms; after a start of the server: since it was first rated. */
  sideSince: number;
  /** Changes of the side in the last `windowH` hours. */
  sideFlips: number;
}

export class SideAges {
  private readonly bySymbol = new Map<string, { side: Side; since: number; flips: number[]; seen: number }>();

  constructor(private readonly windowH: number) {}

  /** One recalculation of one coin. */
  step(symbol: string, side: Side, ts: number): SideAge {
    const from = ts - this.windowH * HOUR_MS;
    let known = this.bySymbol.get(symbol);
    if (!known || known.seen < from) this.bySymbol.set(symbol, (known = { side, since: ts, flips: [], seen: ts }));
    known.seen = ts;
    known.flips = known.flips.filter((t) => t > from);
    if (known.side !== side) {
      known.side = side;
      known.since = ts;
      known.flips.push(ts);
    }
    return { sideSince: known.since, sideFlips: known.flips.length };
  }

  /** Forgets the coins not rated for the whole window. */
  prune(ts: number): void {
    for (const [symbol, { seen }] of this.bySymbol) if (seen < ts - this.windowH * HOUR_MS) this.bySymbol.delete(symbol);
  }
}
