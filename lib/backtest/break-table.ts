import { DEFAULTS } from "@/config/defaults";
import { REVERSAL_COMPONENTS, type ReversalComponentKey, type ReversalWeights } from "@/lib/reversal/exhaustion";
import type { StructureBreak } from "@/lib/reversal/tracker";
import type { ReversalComponents, Side } from "@/lib/types";

const CFG = DEFAULTS.reversal;
const WIDTH = REVERSAL_COMPONENTS.length;

/** What the trade of a break by its plan gave. */
export interface BreakTrade {
  netR: number;
  costR: number;
  outcome: number;
  /** When the plan is over, with its takes at TP2 and TP3: until then the coin gets no other. */
  overTs: number;
}

/** The structure breaks of one coin in the order of time, by column: a run has hundreds of thousands. */
interface Columns {
  ts: number[];
  /** Number of the top it belongs to: the same Setup with the same B. */
  top: number[];
  /** Number of the Setup. */
  setup: number[];
  short: boolean[];
  b: number[];
  atr: number[];
  netR: number[];
  costR: number[];
  outcome: number[];
  overTs: number[];
  /** `WIDTH` values a row, NaN where one is not known. */
  components: number[];
}

const empty = (): Columns => ({ ts: [], top: [], setup: [], short: [], b: [], atr: [], netR: [], costR: [], outcome: [], overTs: [], components: [] });

/** One break of a coin, by its place in the table. */
export type BreakVisitor = (coin: Columns, row: number) => void;

/**
 * Every structure break of a run that some weights of E could have made a Trigger (PRD §12.4). A Trigger is the first break
 * at a top with E ≥ 60, so a later one at the same top matters only when some component is larger than it was before: the
 * others are left out. Five in six of them are.
 */
export class BreakTable {
  private readonly coins: { symbol: string; rows: Columns }[] = [];

  /** `add` takes the breaks of one coin in the order of time; `trade` is asked only for those that are kept. */
  coin(symbol: string): (found: StructureBreak, trade: () => BreakTrade | null) => void {
    const rows = empty();
    this.coins.push({ symbol, rows });
    let setupId = "";
    let b = NaN;
    let [setup, top] = [-1, -1];
    /** The breaks kept at this top. */
    let kept: Partial<ReversalComponents>[] = [];
    return (found, trade) => {
      if (found.id !== setupId) {
        setupId = found.id;
        setup++;
        b = NaN;
      }
      if (found.b.price !== b) {
        b = found.b.price;
        top++;
        kept = [];
      }
      if (kept.some((before) => covers(before, found.components))) return;
      const result = trade();
      if (!result) return;
      kept.push(found.components);
      rows.ts.push(found.ts);
      rows.top.push(top);
      rows.setup.push(setup);
      rows.short.push(found.side === "short");
      rows.b.push(b);
      rows.atr.push(found.plan.atr);
      rows.netR.push(result.netR);
      rows.costR.push(result.costR);
      rows.outcome.push(result.outcome);
      rows.overTs.push(result.overTs);
      for (const key of REVERSAL_COMPONENTS) rows.components.push(found.components[key] ?? NaN);
    };
  }

  get size(): number {
    return this.coins.reduce((sum, { rows }) => sum + rows.ts.length, 0);
  }

  /** Visits the rows of [from; to) that would be Triggers with these weights: the rules are those of `ReversalTracker`. */
  triggers(score: (coin: Columns, row: number) => number, from: number, to: number, visit: BreakVisitor): void {
    for (const { rows } of this.coins) {
      const { ts, top, setup, short, b, atr, overTs } = rows;
      let last = -1;
      for (let i = lowerBound(ts, from); i < ts.length && ts[i] < to; i++) {
        if (last >= 0) {
          if (top[i] === top[last] || ts[i] < overTs[last]) continue;
          // the same leg gets another plan only from a new extreme that would have cancelled the last one
          if (setup[i] === setup[last] && (short[i] ? 1 : -1) * (b[i] - b[last]) < CFG.cancel.newExtremeAtr * atr[last]) continue;
        }
        if (score(rows, i) < CFG.exhaustionMin) continue;
        last = i;
        visit(rows, i);
      }
    }
  }

  /** Visits the first break at every top of [from; to), whatever its E. */
  tops(from: number, to: number, visit: BreakVisitor, side: Side | null = null): void {
    for (const { rows } of this.coins) {
      const { ts, top, short } = rows;
      for (let i = lowerBound(ts, from); i < ts.length && ts[i] < to; i++) {
        if (i > 0 && top[i] === top[i - 1]) continue;
        if (side === null || short[i] === (side === "short")) visit(rows, i);
      }
    }
  }
}

/** E of a row with these weights, rounded as the tracker does. */
export function scorer(weights: ReversalWeights): (coin: Columns, row: number) => number {
  const w = REVERSAL_COMPONENTS.map((key) => weights[key]);
  return ({ components }, row) => {
    let [sum, total] = [0, 0];
    for (let k = 0, at = row * WIDTH; k < WIDTH; k++, at++) {
      const value = components[at];
      if (value !== value) continue;
      sum += w[k] * value;
      total += w[k];
    }
    return total > 0 ? Math.round((sum / total) * 1000) / 10 : 0;
  };
}

/** `later` has nothing that `before` had less of: its E cannot be higher with any weights. */
function covers(before: Partial<ReversalComponents>, later: Partial<ReversalComponents>): boolean {
  return REVERSAL_COMPONENTS.every((key: ReversalComponentKey) => {
    const [x, y] = [before[key], later[key]];
    // a component that appears or goes away changes the scale of all the others
    return x === undefined || y === undefined ? x === y : x >= y;
  });
}

function lowerBound(list: readonly number[], x: number): number {
  let [from, to] = [0, list.length];
  while (from < to) {
    const mid = (from + to) >> 1;
    if (list[mid] < x) from = mid + 1;
    else to = mid;
  }
  return from;
}
