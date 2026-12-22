import { DEFAULTS } from "@/config/defaults";

const { reachPx } = DEFAULTS.alerts.levelButton;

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
