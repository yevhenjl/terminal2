// The search over the weights of the Exhaustion Score E (PRD §12.4): the walk-forward of the Scalp Rating's calibration with
// another goal, the average R of the Triggers with E ≥ 60. Pure and deterministic.
import { DEFAULTS } from "@/config/defaults";
import { REVERSAL_COMPONENTS, type ReversalWeights } from "@/lib/reversal/exhaustion";
import type { BacktestParams, ReversalCalibration } from "@/lib/types";
import { scorer, type BreakTable } from "./break-table";
import { judgeDeciles, toSteps, walkForward } from "./calibration";
import { TradeStats } from "./compare";
import { BAR_MS } from "./params";
import { decilesOfE } from "./reversal-deciles";

const CFG = DEFAULTS.backtest;
const DAY_MS = 86_400_000;
const { step: STEP } = CFG.calibration;

/** History has no liquidations, so their weight stays the trader's; the search shares out the rest. */
const FITTED = REVERSAL_COMPONENTS.filter((key) => key !== "liq");

type Goal = "net" | "gross";

/** UTC ms, `to` excluded. */
interface Span {
  from: number;
  to: number;
}

export interface ReversalCalibrationInput {
  breaks: BreakTable;
  params: Pick<BacktestParams, "from" | "to" | "reversalWeights">;
  /** 0…1. */
  onProgress?: (part: number) => void;
}

/** Null when the training or all test weeks together have too few Triggers to tell anything (PRD §12.4: 200). */
export function calibrateReversal({ breaks, params, onProgress }: ReversalCalibrationInput): ReversalCalibration | null {
  const { reversalWeights: present } = params;
  const own = toSteps(REVERSAL_COMPONENTS.map((key) => present[key]));
  const liq = own[REVERSAL_COMPONENTS.indexOf("liq")];
  const starts = [FITTED.map((key) => own[REVERSAL_COMPONENTS.indexOf(key)]), evenly(100 / STEP - liq, FITTED.length)];
  const toWeights = (units: readonly number[]): ReversalWeights => {
    const out = { ...present, liq: liq * STEP };
    FITTED.forEach((key, k) => { out[key] = units[k] * STEP; });
    return out;
  };

  const collect = (weights: ReversalWeights, { from, to }: Span, ...into: TradeStats[]) =>
    breaks.triggers(scorer(weights), from, to, (coin, i) => {
      for (const stats of into) stats.add(coin.ts[i], coin.netR[i], coin.costR[i], coin.outcome[i] === 1);
    });
  /** Average R of the Triggers; a choice that leaves too few of them is none. */
  const value = (weights: ReversalWeights, { from, to }: Span, goal: Goal) => {
    let n = 0;
    let sum = 0;
    breaks.triggers(scorer(weights), from, to, (coin, i) => {
      n++;
      sum += goal === "net" ? coin.netR[i] : coin.netR[i] + coin.costR[i];
    });
    return n >= CFG.minEvents ? sum / n : -Infinity;
  };
  /** From each start the one step of 5 points between two components that gains most, until none gains. */
  const fit = (span: Span, goal: Goal): { weights: ReversalWeights; value: number } => {
    const ends = starts.map((start) => {
      let units = [...start];
      let reached = value(toWeights(units), span, goal);
      for (;;) {
        let best: { units: number[]; value: number } | null = null;
        for (let less = 0; less < units.length; less++) {
          if (units[less] === 0) continue;
          for (let more = 0; more < units.length; more++) {
            if (more === less) continue;
            const moved = units.with(less, units[less] - 1);
            moved[more]++;
            const v = value(toWeights(moved), span, goal);
            if (v > (best?.value ?? reached) + 1e-9) best = { units: moved, value: v };
          }
        }
        if (!best) return { weights: toWeights(units), value: reached };
        ({ units, value: reached } = best);
      }
    });
    return ends.reduce((best, end) => (end.value > best.value + 1e-9 ? end : best));
  };

  const at = (bar: number) => params.from + bar * BAR_MS;
  // a plan of the training must be over before the test begins
  const windows = walkForward({ ...params, horizonBars: DEFAULTS.reversal.maxPlanBars })
    .map(({ train, test }) => ({ train: { from: at(train.from), to: at(train.to) }, test: { from: at(test.from), to: at(test.to) } }));
  let done = 0;
  const step = () => onProgress?.(++done / (windows.length + 1));

  const [inSample, fitted, grossFitted, current, any] = Array.from({ length: 5 }, () => new TradeStats());
  const rows: (ReversalCalibration["windows"][number] & { train: Span })[] = [];
  for (const { train, test } of windows) {
    const net = fit(train, "net");
    if (net.value > -Infinity) {
      const [inThis, outThis] = [new TradeStats(), new TradeStats()];
      collect(net.weights, train, inThis, inSample);
      collect(net.weights, test, outThis, fitted);
      collect(fit(train, "gross").weights, test, grossFitted);
      collect(present, test, current);
      breaks.tops(test.from, test.to, (coin, i) => any.add(coin.ts[i], coin.netR[i], coin.costR[i], coin.outcome[i] === 1));
      rows.push({ ...test, weights: net.weights, inSampleR: inThis.value.avgR, outOfSampleR: outThis.value.avgR, train });
    }
    step();
  }
  const last: Span = { from: Math.max(params.from, params.to - CFG.walkForward.trainDays * DAY_MS), to: params.to };
  const proposal = fit(last, "net");
  step();
  if (fitted.value.n < CFG.minEvents || current.value.n < CFG.minEvents || proposal.value === -Infinity) return null;

  const over = (spanOf: (row: (typeof rows)[number]) => Span) => rows.map((row) => ({ score: scorer(row.weights), span: spanOf(row) }));
  const deciles = decilesOfE(breaks, over(({ from, to }) => ({ from, to })));
  const gain = fitted.net.minus(current.net);
  const [inR, outR] = [inSample.value.avgR, fitted.value];
  const verdict = {
    monotonic: judgeDeciles(deciles).monotonic,
    positive: outR.seR !== null && outR.avgR > 2 * outR.seR,
    better: gain.error !== null && gain.mean > 2 * gain.error,
    overfit: inR - outR.avgR > CFG.calibration.maxGap * Math.abs(inR),
  };
  return {
    weights: proposal.weights, currentWeights: { ...present },
    inSample: inSample.value, fitted: outR, grossFitted: grossFitted.value, current: current.value, any: any.value,
    windows: rows.map(({ from, to, weights, inSampleR, outOfSampleR }) => ({ from, to, weights, inSampleR, outOfSampleR })),
    gainR: gain.mean, gainSeR: gain.error,
    inSampleDeciles: decilesOfE(breaks, over(({ train }) => train)), deciles,
    verdict, passed: verdict.monotonic && verdict.positive && verdict.better,
  };
}

function evenly(steps: number, parts: number): number[] {
  return Array.from({ length: parts }, (_, i) => Math.floor(steps / parts) + (i < steps % parts ? 1 : 0));
}
