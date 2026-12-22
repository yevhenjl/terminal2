import { DEFAULTS } from "@/config/defaults";
import type { BookFrame } from "@/lib/book/order-book";
import type { Wall } from "@/lib/book/walls";
import { StickyHover } from "@/lib/chart/sticky-hover";
import { roundToTick } from "@/lib/fib/levels";

const { dwellMs, graceMs, reachPx } = DEFAULTS.alerts.levelButton;

/** A horizontal line of the chart that an alert can be put on (PRD §13.4): a Fib level, a period level, an edge of an HTF Zone. */
export interface ChartLevel {
  /** The same level after its price has moved. */
  key: string;
  label: string;
  price: number;
  /** Where its line starts, px of the pane; from the left edge when absent. */
  fromX?: number;
  /** Its text on the chart, when that may stand apart from the line. */
  textBox?: { left: number; right: number; top: number; bottom: number };
}

/** The level under the pointer: the one whose text it is on, else the one with the nearest line within reach. The first one of a tie. */
export function levelAt(levels: readonly ChartLevel[], { x, y }: { x: number; y: number }, toY: (price: number) => number | null): ChartLevel | null {
  let best: ChartLevel | null = null;
  let bestDist = Infinity;
  for (const level of levels) {
    const { fromX = 0, textBox: box } = level;
    const line = toY(level.price);
    const onText = box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    const dist = onText ? 0 : line === null || x < fromX ? Infinity : Math.abs(line - y);
    if (dist <= reachPx && dist < bestDist) [best, bestDist] = [level, dist];
  }
  return best;
}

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

  /** The chart may have moved, or the levels: the button follows the price of its level, and goes when the line has left it. */
  recheck(levels: readonly ChartLevel[], toY: (price: number) => number | null): void {
    const shown = this.get();
    if (!shown) return;
    const now = levels.find((l) => l.key === shown.key);
    const line = now ? toY(now.price) : null;
    if (!now || line === null || Math.abs(line - shown.y) > reachPx) this.clear();
    else if (now.price !== shown.price) this.refresh((value) => (value.key === now.key ? { ...value, price: now.price } : value));
  }
}

/**
 * The price an alert on a Wall stands at: the edge of its bin that the price comes to first, so it fires before the Wall is
 * eaten. A bin holds the prices from `from` up to, not including, `to`.
 */
export function wallAlertPrice({ side, from, to }: Pick<Wall, "side" | "from" | "to">, tickSize: string): number {
  return roundToTick(side === "ask" ? from : to - Number(tickSize), tickSize);
}

/** The same for the largest Wall of the bin that holds `price`; null when there is none. */
export function wallAlertAt({ walls }: Pick<BookFrame, "walls">, price: number, tickSize: string): number | null {
  const here = walls.filter((w) => price >= w.from && price < w.to).sort((a, b) => b.usdt - a.usdt);
  return here.length > 0 ? wallAlertPrice(here[0], tickSize) : null;
}
