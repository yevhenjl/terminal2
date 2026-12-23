// The trade of a Reversal Setup by its own Trade Plan (PRD §12.3): the stop, the takes and the time stop of the plan in
// place of equal barriers in ATR₅. Pure; the same walk serves the coin itself and the random coin it is compared with.
import { DEFAULTS } from "@/config/defaults";
import type { BacktestParams, Side } from "@/lib/types";

const CFG = DEFAULTS.reversal;
const BAR_MIN = 5;
const SPLIT = CFG.exitSplit.map((percent) => percent / 100);
const FILL_MIN = CFG.limitEntry.bars;
/** Minutes until a position without TP1 is closed, and until the rest is closed whatever happened. */
const TIME_STOP_MIN = CFG.timeStopBars * BAR_MIN;
export const PLAN_MIN = CFG.maxPlanBars * BAR_MIN;

/** 1m candles by column, every minute in its place. */
export interface Path {
  o: ArrayLike<number>;
  h: ArrayLike<number>;
  l: ArrayLike<number>;
  c: ArrayLike<number>;
}

export interface PlanPrices {
  side: Side;
  /** The market entry: the close of the candle that triggered. */
  entry: number;
  sl: number;
  tp: readonly [number, number, number];
  /** The «лимитом» entry of the plan card; null when the card offers none. */
  limit: number | null;
}

/** `tp1`: the whole position leaves at TP1. `split`: 50/30/20% at the takes, after TP1 the stop at break-even. */
export type PlanExit = "tp1" | "split";

export interface PlanVariant {
  exit: PlanExit;
  execution: BacktestParams["execution"];
}

/** Every way a plan is traded in the report. */
export const PLAN_VARIANTS: readonly PlanVariant[] = (["takerTaker", "makerEntry"] as const).flatMap((execution) =>
  (["tp1", "split"] as const).map((exit) => ({ exit, execution })));

export interface PlanResult {
  /** Index of the minute the position was opened in, and of the one it was closed in. */
  from: number;
  to: number;
  entry: number;
  /** Average price of the exits. */
  exit: number;
  /** 1 when TP1 came before the stop, −1 the stop first, 0 the time ran out. */
  outcome: 1 | 0 | -1;
  /** Before costs, in parts of the distance to the stop. */
  grossR: number;
  /** The costs in the same parts. */
  costR: number;
}

/**
 * The trade of a plan from the open of the minute `first` on; null when the limit order was not offered or not filled.
 * `cost`: of the whole trade, a share of the price. The rules are those of `BarrierSimulator`: a minute that reaches the stop
 * and a take counts as the stop, one that opens beyond the stop closes at its open, a limit order must be traded through, and
 * of the minute that filled it only the close proves a take. Of the minute of TP1 only the close tells that the price came
 * back to the break-even: which way it went inside is not known.
 */
export function tradePlanned({ o, h, l, c }: Path, first: number, plan: PlanPrices, { exit, execution }: PlanVariant, cost: number): PlanResult | null {
  const { side, sl, tp } = plan;
  const d = side === "long" ? 1 : -1;
  const [best, worst] = side === "long" ? [h, l] : [l, h];
  const past = (price: number, level: number) => d * (price - level) >= 0;

  const maker = execution === "makerEntry";
  let from = first;
  let { entry } = plan;
  if (maker) {
    if (plan.limit === null) return null;
    entry = plan.limit;
    while (from < first + FILL_MIN && d * (worst[from] - entry) >= 0) from++;
    if (from === first + FILL_MIN) return null;
  }
  const risk = Math.abs(entry - sl);
  const even = entry * (1 + d * cost);
  const parts = exit === "tp1" ? [1] : SPLIT;
  let left = 1;
  let sum = 0;
  let taken = 0;
  let stop = sl;
  const close = (part: number, price: number) => {
    sum += part * price;
    left -= part;
  };
  const done = (to: number, outcome: PlanResult["outcome"]): PlanResult =>
    ({ from, to, entry, exit: sum, outcome, grossR: (d * (sum - entry)) / risk, costR: (cost * entry) / risk });

  for (let i = from; i < first + PLAN_MIN; i++) {
    if (d * (worst[i] - stop) <= 0) {
      close(left, past(o[i], stop) ? stop : o[i]);
      return done(i, taken > 0 ? 1 : -1);
    }
    const reached = maker && i === from ? c[i] : best[i];
    while (taken < parts.length && past(reached, tp[taken])) {
      // the last part takes what the rounding left
      close(taken === parts.length - 1 ? left : parts[taken], tp[taken]);
      taken++;
    }
    if (taken === parts.length) return done(i, 1);
    if (taken > 0 && stop !== even && past(reached, even)) {
      stop = even;
      if (!past(c[i], even)) {
        close(left, even);
        return done(i, 1);
      }
    }
    if (i === first + (taken > 0 ? PLAN_MIN : TIME_STOP_MIN) - 1) {
      close(left, c[i]);
      return done(i, taken > 0 ? 1 : 0);
    }
  }
  throw new Error("a plan ends with its time");
}
