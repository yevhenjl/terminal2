import { paysOff } from "@/lib/reversal/plan";
import { limitEntry } from "@/lib/reversal/plan-lines";
import type { StructureBreak } from "@/lib/reversal/tracker";
import type { BacktestMetrics, BacktestParams, PlanHistory, ReversalReport, ReversalStats, ReversalVariant, Side } from "@/lib/types";
import type { Benchmark } from "./benchmark";
import { BreakTable, scorer } from "./break-table";
import { DailyMean, TradeStats } from "./compare";
import type { SymbolHistory } from "./history";
import { metricsOf, type Distances } from "./metrics";
import type { OiHistory } from "./oi-history";
import { byEntry } from "./order";
import { costOf } from "./params";
import { PlanMarket } from "./plan-market";
import { PLAN_MIN, PLAN_VARIANTS, tradePlanned, type PlanPrices, type PlanResult } from "./plan-trade";
import { calibrateReversal } from "./reversal-calibration";
import { decilesOfE } from "./reversal-deciles";
import { ReversalReplay } from "./reversal-replay";
import type { RunTrade } from "./session";

const MIN_MS = 60_000;
const SIDES: readonly Side[] = ["short", "long"];
/** The entry and the exit that the plan card speaks of. */
const MARKET = PLAN_VARIANTS.findIndex((v) => v.exit === "tp1" && v.execution === "takerTaker");

export const reversalEvent = (side: Side): string => `reversal:${side}`;

/** A Trigger with its trades, and those of the same plan on the other coins of the Universe. */
interface Traded {
  symbol: string;
  /** When it came, and the minute its trades begin at. */
  ts: number;
  entryTs: number;
  e: number;
  atr: number;
  plan: PlanPrices;
  paying: boolean;
  /** By `PLAN_VARIANTS`; null where the limit order was not offered or not filled. */
  results: (PlanResult | null)[];
}

/** Sums over the other coins, by variant. */
interface Others {
  n: number;
  net: number;
  gross: number;
}

export type StudySkip = "unfinished" | "hole" | "unfilled";

export interface StudyResult {
  trades: RunTrade[];
  metrics: Record<string, BacktestMetrics>;
  report: ReversalReport;
}

/**
 * The Reversal Setups of a run (PRD §10.7, §12.3): every Trigger of the live state machine traded by its own plan in each of
 * `PLAN_VARIANTS`, next to the same plan on the other coins, and every structure break for the deciles of E and the search
 * over its weights. The trades of the report leave whole at TP1, with the run's execution.
 */
export class ReversalStudy {
  private readonly traded: Traded[] = [];
  private readonly breaks = new BreakTable();
  private readonly market: PlanMarket | null;
  /** Costs of a trade by variant, as a share of the price. */
  private readonly costs: readonly number[];
  private readonly own: number;

  constructor(private readonly params: BacktestParams, private readonly skip: (reason: StudySkip) => void) {
    this.market = params.baseline ? new PlanMarket(params.from, params.to) : null;
    this.costs = PLAN_VARIANTS.map(({ execution }) => costOf({ ...params, execution }));
    this.own = PLAN_VARIANTS.findIndex((v) => v.exit === "tp1" && v.execution === params.execution);
  }

  /** What the replay of a coin needs; the coins come one after another. */
  coin(history: SymbolHistory, bench: Benchmark | null) {
    const { symbol, minutes } = history;
    const { params, costs } = this;
    this.market?.add(symbol, minutes);
    const add = this.breaks.coin(symbol);
    const index = new Map<number, number>();
    for (let i = 0; i < minutes.t.length; i++) index.set(minutes.t[i], i);
    const inPeriod = ({ ts }: StructureBreak) => ts >= params.from && ts < params.to;

    /** The first minute of a plan's trade. An event counts only when its longest trade has its whole time in the history. */
    const start = ({ plan }: StructureBreak): number | "unfinished" | "hole" => {
      const first = index.get(plan.entryT);
      const end = plan.entryT + (PLAN_MIN - 1) * MIN_MS;
      if (minutes.t[minutes.t.length - 1] < end) return "unfinished";
      return first === undefined || minutes.t[first + PLAN_MIN - 1] !== end ? "hole" : first;
    };
    const results = (found: StructureBreak, first: number, plan: PlanPrices) =>
      PLAN_VARIANTS.map((variant, i) => tradePlanned(minutes, first, plan, variant, costs[i]));

    return {
      reversal: (oi: OiHistory) => new ReversalReplay(history, oi, bench, {
        weights: params.reversalWeights, takerFeeBps: params.feeBps,
        onBreak: (found) => {
          if (!inPeriod(found)) return;
          add(found, () => {
            const first = start(found);
            if (typeof first === "string") return null;
            const [whole, split] = results(found, first, pricesOf(found)) as [PlanResult, PlanResult];
            return { netR: whole.grossR - whole.costR, costR: whole.costR, outcome: whole.outcome, overTs: found.plan.entryT + (split.to - first + 1) * MIN_MS };
          });
        },
      }),
      /** The coin is in the Universe at the open `t` of a 5m candle. */
      member: (t: number) => this.market?.setMember(symbol, t),
      trigger: (found: StructureBreak) => {
        if (!inPeriod(found)) return;
        const first = start(found);
        if (typeof first === "string") return this.skip(first);
        const plan = pricesOf(found);
        this.traded.push({
          symbol, ts: found.ts, entryTs: found.plan.entryT, e: found.e, atr: found.plan.atr, plan, paying: paysOff(found.plan),
          // indices count from the entry: the minutes themselves are not kept
          results: results(found, first, plan).map((r) => r && { ...r, from: r.from - first, to: r.to - first }),
        });
      },
    };
  }

  finish(onProgress: (part: number) => void): StudyResult {
    this.traded.sort((a, b) => a.entryTs - b.entryTs || (a.symbol < b.symbol ? -1 : 1));
    const others = this.traded.map(({ symbol, entryTs, plan, atr }) => {
      const sums = PLAN_VARIANTS.map((): Others => ({ n: 0, net: 0, gross: 0 }));
      this.market?.others(symbol, entryTs, { ...plan, atr }, this.costs, (variant, { grossR, costR }) => {
        const sum = sums[variant];
        sum.n++;
        sum.net += grossR - costR;
        sum.gross += grossR;
      });
      return sums;
    });

    const variants: ReversalVariant[] = SIDES.flatMap((side) => [false, true].flatMap((paying) => PLAN_VARIANTS.map((variant, i) => {
      const chosen = this.traded.map((_, at) => at).filter((at) => this.traded[at].plan.side === side && (!paying || this.traded[at].paying));
      return { side, ...variant, paying, stats: this.stats(chosen, others, i) };
    })));

    const trades: RunTrade[] = [];
    const distances = new Map<RunTrade, Distances>();
    for (const { symbol, ts, entryTs, e, atr, plan, results } of this.traded) {
      const result = results[this.own];
      if (!result) {
        this.skip("unfilled");
        continue;
      }
      const trade: RunTrade = {
        symbol, event: reversalEvent(plan.side), side: plan.side, signalTs: ts, entryTs: entryTs + result.from * MIN_MS, entry: result.entry,
        exitTs: entryTs + (result.to + 1) * MIN_MS, exit: result.exit, atr, outcome: result.outcome, r: result.grossR - result.costR, strength: e,
      };
      trades.push(trade);
      distances.set(trade, { risk: Math.abs(result.entry - plan.sl), reward: Math.abs(plan.tp[0] - result.entry) });
    }
    trades.sort(byEntry);

    const metrics: StudyResult["metrics"] = {};
    const [long, short] = [this.card("long"), this.card("short")];
    for (const side of SIDES) {
      const own = trades.filter((trade) => trade.side === side);
      if (own.length === 0) continue;
      const { seR, baseline } = variants.find((v) => v.side === side && !v.paying && v.exit === "tp1" && v.execution === this.params.execution)!.stats;
      metrics[reversalEvent(side)] = {
        ...metricsOf(own, this.params, (trade) => distances.get(trade)!), seR,
        baseline: baseline && { n: baseline.n, avgR: baseline.avgR, edgeR: baseline.edgeR, edgeSeR: baseline.edgeSeR },
      };
    }
    const { from, to, reversalWeights, calibrate } = this.params;
    const deciles = (side: Side) => decilesOfE(this.breaks, [{ score: scorer(reversalWeights), span: { from, to } }], side);
    return {
      trades, metrics,
      report: {
        variants, deciles: { long: deciles("long"), short: deciles("short") },
        history: { long: long.history, short: short.history }, tp1BelowCosts: { long: long.tp1BelowCosts, short: short.tp1BelowCosts },
        calibration: calibrate ? calibrateReversal({ breaks: this.breaks, params: this.params, onProgress }) : null,
      },
    };
  }

  private stats(chosen: readonly number[], others: readonly Others[][], variant: number): ReversalStats {
    const own = new TradeStats();
    const [random, edge, grossEdge] = [new DailyMean(), new DailyMean(), new DailyMean()];
    for (const at of chosen) {
      const { entryTs, results } = this.traded[at];
      const result = results[variant];
      if (!result) continue;
      const { grossR, costR, outcome } = result;
      own.add(entryTs, grossR - costR, costR, outcome === 1);
      const { n, net, gross } = others[at][variant];
      if (n === 0) continue;
      random.add(entryTs, net / n);
      edge.add(entryTs, grossR - costR - net / n);
      grossEdge.add(entryTs, grossR - gross / n);
    }
    return {
      ...own.value,
      baseline: edge.count === 0 ? null
        : { n: edge.count, avgR: random.mean, edgeR: edge.mean, edgeSeR: edge.error, grossEdgeR: grossEdge.mean, grossEdgeSeR: grossEdge.error },
    };
  }

  /**
   * The line of the plan card, for its entry at the market whatever the run's own is. Its R:R counts the costs into the risk, so
   * that the stop is −1R, and so does this. Next to it the share of plans whose TP1 is nearer than the costs: these lose even
   * when they win.
   */
  private card(side: Side): { history: PlanHistory | null; tp1BelowCosts: number | null } {
    const mean = new DailyMean();
    const cost = this.costs[MARKET];
    let [n, takes, below] = [0, 0, 0];
    for (const { plan, entryTs, results } of this.traded) {
      const result = results[MARKET];
      if (plan.side !== side || !result) continue;
      const { entry, grossR, costR, outcome } = result;
      const risk = Math.abs(entry - plan.sl);
      mean.add(entryTs, ((grossR - costR) * risk) / (risk + cost * entry));
      n++;
      if (outcome === 1) takes++;
      if (Math.abs(plan.tp[0] - entry) <= cost * entry) below++;
    }
    return n === 0 ? { history: null, tp1BelowCosts: null } : { history: { n, tp1Share: takes / n, expectancyR: mean.mean, seR: mean.error }, tp1BelowCosts: below / n };
  }
}

const pricesOf = ({ plan, level }: StructureBreak): PlanPrices =>
  ({ side: plan.side, entry: plan.entry, sl: plan.sl, tp: plan.tp, limit: limitEntry(plan, level)?.plan.entry ?? null });
