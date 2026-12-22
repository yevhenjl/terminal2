import { DEFAULTS } from "@/config/defaults";
import type { BookFrame } from "@/lib/book/order-book";
import type { Wall } from "@/lib/book/walls";
import type { ChartLevel } from "@/lib/chart/chart-level";
import { StickyHover } from "@/lib/chart/sticky-hover";
import { roundToTick } from "@/lib/fib/levels";

const { dwellMs, graceMs, reachPx } = DEFAULTS.alerts.levelButton;

/** A level under the pointer. */
export interface LevelHover extends Pick<ChartLevel, "key" | "label" | "price"> {
  /** Where its button came up: at the pointer's x, on the line. */
  x: number;
  y: number;
  /** The button stands left of the pointer: there is more room. */
  toLeft: boolean;
}

export class LevelHoverStore extends StickyHover<LevelHover> {
  constructor() {
    super({ sticky: () => true, same: (a, b) => a.key === b.key, dwellMs, graceMs });
  }

  /** The chart may have moved, or the levels: the button follows its level, and goes when the line has left it. */
  recheck(levels: readonly ChartLevel[], toY: (price: number) => number | null): void {
    const shown = this.get();
    if (!shown) return;
    const now = levels.find((l) => l.key === shown.key);
    const line = now ? toY(now.price) : null;
    if (!now || line === null || Math.abs(line - shown.y) > reachPx) this.clear();
    else if (now.price !== shown.price || now.label !== shown.label) {
      this.refresh((value) => (value.key === now.key ? { ...value, price: now.price, label: now.label } : value));
    }
  }
}

/** An alert the trader can put on a Wall. */
export interface WallAlert {
  side: Wall["side"];
  price: number;
}

/**
 * On the edge of the Wall's bin that the price comes to first, so it fires before the Wall is eaten. A bin holds the prices
 * from `from` up to, not including, `to`.
 */
export const wallAlert = ({ side, from, to }: Pick<Wall, "side" | "from" | "to">, tickSize: string): WallAlert =>
  ({ side, price: roundToTick(side === "ask" ? from : to - Number(tickSize), tickSize) });

/** The price has not come to it yet. On a wide scale the bin of a near Wall may hold the price itself. */
export const isAhead = ({ side, price }: WallAlert, mid: number | null): boolean =>
  mid === null || (side === "ask" ? price > mid : price < mid);

/** For the largest Wall of the bin that holds `price`; null when there is none, or the price is at it already. */
export function wallAlertAt({ walls, mid }: Pick<BookFrame, "walls" | "mid">, price: number, tickSize: string): WallAlert | null {
  const [wall] = walls.filter((w) => price >= w.from && price < w.to).sort((a, b) => b.usdt - a.usdt);
  const alert = wall ? wallAlert(wall, tickSize) : null;
  return alert && isAhead(alert, mid) ? alert : null;
}
