// Calibration of the Scalp Rating (PRD §12.4): every rating of a run with what an entry at that moment gave, a coordinate
// search over the weights, and walk-forward: fit on 30 days, look at the next 7, move on by 7. Pure and deterministic.
import { DEFAULTS } from "@/config/defaults";
import { COMPONENT_KEYS, type ComponentKey, type RatingWeights } from "@/lib/rating/score";
import type { BacktestDecile, BacktestParams, RatingCalibration, RatingCalibrationStats, Settings } from "@/lib/types";
import { DailyMean } from "./compare";
import { BAR_MS } from "./params";

const CFG = DEFAULTS.backtest;
const DAY_MS = 86_400_000;
const { step: STEP } = CFG.calibration;

export type Mode = Exclude<Settings["directionMode"], "auto">;
export const MODES: readonly Mode[] = ["momentum", "meanReversion"];
/** `net` = R after costs, the goal of the PRD; `gross` = before them: costs alone make a volatile coin look better. */
type Goal = "net" | "gross";

/** History has no spread, so s_cost is never known in it: its weight stays the trader's, the search shares out the rest. */
const FITTED: readonly ComponentKey[] = COMPONENT_KEYS.filter((k) => k !== "cost");
const WIDTH = FITTED.length;
/** SR has one decimal: 0…1000 tenths. */
const TENTHS = 1001;

/** One coin at one 5m open with one Direction Mode. */
export interface Snapshot {
  /** What the rating knew; a missing component is left out, as it is live. */
  components: Partial<Record<ComponentKey, number>>;
  /** R after costs of an entry in the direction d; NaN when there was none. */
  r: number;
  outcome: number;
}

/** Column storage of one Direction Mode: millions of rows of plain objects would not fit. */
interface Columns {
  components: Float32Array;
  r: Float32Array;
  outcome: Int8Array;
}

const columns = (rows: number): Columns => ({
  components: new Float32Array(rows * WIDTH), r: new Float32Array(rows), outcome: new Int8Array(rows),
});

/** The ratings of one coin, in the order of time. */
class CoinSnapshots {
  count = 0;
  bar: Int32Array;
  penalty: Float32Array;
  turnover: Float64Array;
  cost: Float32Array;
  readonly by: Record<Mode, Columns>;

  constructor(readonly symbol: string, bars: number) {
    this.bar = new Int32Array(bars);
    this.penalty = new Float32Array(bars);
    this.turnover = new Float64Array(bars);
    this.cost = new Float32Array(bars);
    this.by = { momentum: columns(bars), meanReversion: columns(bars) };
  }

  /** Lets go of the room for the moments at which the coin had no rating. */
  trim(): void {
    const { count: n } = this;
    this.bar = this.bar.slice(0, n);
    this.penalty = this.penalty.slice(0, n);
    this.turnover = this.turnover.slice(0, n);
    this.cost = this.cost.slice(0, n);
    for (const mode of MODES) {
      const { components, r, outcome } = this.by[mode];
      this.by[mode] = { components: components.slice(0, n * WIDTH), r: r.slice(0, n), outcome: outcome.slice(0, n) };
    }
  }
}

/** Every rating of a run at the 5m opens of [from; to). */
export class RatingSnapshots {
  private readonly coins: CoinSnapshots[] = [];
  private readonly bars: number;

  constructor(private readonly from: number, to: number) {
    this.bars = Math.ceil((to - from) / BAR_MS);
  }

  /** `add` takes the ratings of this coin in the order of time; `done` ends it. */
  coin(symbol: string): { add: (row: SnapshotRow) => void; done: () => void } {
    const coin = new CoinSnapshots(symbol, this.bars);
    this.coins.push(coin);
    return {
      add: ({ t, penalty, turnover, costR, by }) => {
        const i = coin.count++;
        coin.bar[i] = (t - this.from) / BAR_MS;
        coin.penalty[i] = penalty;
        coin.turnover[i] = turnover;
        coin.cost[i] = costR;
        for (const mode of MODES) {
          const { components, r, outcome } = by[mode];
          const to = coin.by[mode];
          FITTED.forEach((key, k) => { to.components[i * WIDTH + k] = components[key] ?? NaN; });
          to.r[i] = r;
          to.outcome[i] = outcome;
        }
      },
      done: () => coin.trim(),
    };
  }

  /** The ratings by moment, the coins of one moment by name; what was collected is given up on the way. */
  table(): Table {
    const coins = this.coins.splice(0).sort((a, b) => a.symbol.localeCompare(b.symbol));
    const starts = new Int32Array(this.bars + 1);
    for (const { bar } of coins) for (const b of bar) starts[b + 1]++;
    for (let b = 0; b < this.bars; b++) starts[b + 1] += starts[b];
    const rows = starts[this.bars];
    const next = starts.slice();
    const table: Table = {
      from: this.from, starts, penalty: new Float32Array(rows), turnover: new Float64Array(rows), cost: new Float32Array(rows),
      by: { momentum: columns(rows), meanReversion: columns(rows) },
    };
    for (let coin = coins.shift(); coin; coin = coins.shift()) {
      for (let i = 0; i < coin.count; i++) {
        const at = next[coin.bar[i]]++;
        table.penalty[at] = coin.penalty[i];
        table.turnover[at] = coin.turnover[i];
        table.cost[at] = coin.cost[i];
        for (const mode of MODES) {
          const source = coin.by[mode];
          const to = table.by[mode];
          for (let k = 0; k < WIDTH; k++) to.components[at * WIDTH + k] = source.components[i * WIDTH + k];
          to.r[at] = source.r[i];
          to.outcome[at] = source.outcome[i];
        }
      }
    }
    return table;
  }
}

export interface SnapshotRow {
  t: number;
  /** Points of the penalties together. */
  penalty: number;
  turnover: number;
  /** Costs of the trade in R, which `r` has paid. */
  costR: number;
  by: Record<Mode, Snapshot>;
}

interface Table {
  from: number;
  /** The rows of the bar `b` are `starts[b]` … `starts[b + 1]` − 1. */
  starts: Int32Array;
  penalty: Float32Array;
  turnover: Float64Array;
  cost: Float32Array;
  by: Record<Mode, Columns>;
}

/** Bars from the start of the run, `to` excluded. */
interface Span {
  from: number;
  to: number;
}

/** Weights as steps of 5 points, in the order of `FITTED`. */
type Units = readonly number[];

/** The weights on the grid of the search: whole steps, 100 together; the share of `cost` is not searched. */
export function toGrid(weights: RatingWeights): { units: number[]; cost: number } {
  const total = COMPONENT_KEYS.reduce((sum, k) => sum + weights[k], 0);
  const all = 100 / STEP;
  const exact = COMPONENT_KEYS.map((k) => (weights[k] * all) / total);
  const units = exact.map(Math.floor);
  // the largest remainders get what the rounding left, the first of equal ones first
  const order = exact.map((x, i) => ({ i, rest: x - Math.floor(x) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (let left = all - units.reduce((a, b) => a + b, 0), i = 0; left > 0; left--, i++) units[order[i].i]++;
  const cost = units[COMPONENT_KEYS.indexOf("cost")];
  return { units: FITTED.map((k) => units[COMPONENT_KEYS.indexOf(k)]), cost: cost * STEP };
}

const toWeights = (units: Units, cost: number): RatingWeights => {
  const out = { ...DEFAULTS.rating.weights, cost };
  FITTED.forEach((key, k) => { out[key] = units[k] * STEP; });
  return out;
};

/** SR of the rows of a span with changing weights, and the first `topN` of every moment. The search asks it millions of times. */
class Scorer {
  private readonly first: number;
  private readonly rows: number;
  /** The components of the span by column, 0 where one is not known, and which are: 1 or 0; null for a column without a gap. */
  private readonly values: Float32Array[] = [];
  private readonly gaps: (Uint8Array | null)[] = [];
  /** Σ units · component and Σ units of the known components, for the weights of `use`. */
  private readonly sum: Float64Array;
  private readonly known: Float64Array;
  private readonly picked: Int32Array;
  private readonly scores: Int32Array;

  constructor(private readonly table: Table, mode: Mode, private readonly span: Span, private readonly topN: number) {
    this.first = table.starts[span.from];
    this.rows = table.starts[span.to] - this.first;
    this.sum = new Float64Array(this.rows);
    this.known = new Float64Array(this.rows);
    this.picked = new Int32Array(topN);
    this.scores = new Int32Array(topN);
    const { components } = table.by[mode];
    for (let k = 0; k < WIDTH; k++) {
      const column = new Float32Array(this.rows);
      let gaps: Uint8Array | null = null;
      for (let i = 0, at = this.first * WIDTH + k; i < this.rows; i++, at += WIDTH) {
        if (Number.isNaN(components[at])) (gaps ??= new Uint8Array(this.rows).fill(1))[i] = 0;
        else column[i] = components[at];
      }
      this.values.push(column);
      this.gaps.push(gaps);
    }
  }

  use(units: Units): void {
    const { sum, known, rows } = this;
    sum.fill(0);
    known.fill(0);
    units.forEach((weight, k) => {
      const column = this.values[k];
      const has = this.gaps[k];
      for (let i = 0; i < rows; i++) {
        sum[i] += weight * column[i];
        known[i] += has ? weight * has[i] : weight;
      }
    });
  }

  /**
   * Calls `visit` with the rows of the top of every moment, as `ratingTop` picks them: with the weights of `use`, or with one
   * step moved from the component `less` to `more`.
   */
  top(visit: (row: number, bar: number) => void, less = 0, more = 0): void {
    const { starts, turnover, penalty } = this.table;
    const { first, picked, scores, topN, sum, known } = this;
    const [eff] = this.values; // the first tie-breaker
    const a = this.values[less];
    const b = this.values[more];
    const hasA = this.gaps[less];
    const hasB = this.gaps[more];
    for (let bar = this.span.from; bar < this.span.to; bar++) {
      let count = 0;
      for (let row = starts[bar]; row < starts[bar + 1]; row++) {
        const i = row - first;
        const w = known[i] + (hasB ? hasB[i] : 1) - (hasA ? hasA[i] : 1);
        const exact = tenthsOf(sum[i] - a[i] + b[i], w, penalty[row]);
        if (count === topN && exact < scores[topN - 1] - 1) continue; // most rows: too low even before the rounding
        const sr = Math.round(exact);
        let at = count;
        while (at > 0) {
          if (sr < scores[at - 1]) break;
          if (sr === scores[at - 1]) {
            const other = picked[at - 1];
            const by = eff[i] - eff[other - first];
            // equal in everything: by name, and that is the order of the rows
            if (by < 0 || (by === 0 && turnover[row] <= turnover[other])) break;
          }
          at--;
        }
        if (at >= topN) continue;
        if (count < topN) count++;
        for (let j = count - 1; j > at; j--) {
          picked[j] = picked[j - 1];
          scores[j] = scores[j - 1];
        }
        picked[at] = row;
        scores[at] = sr;
      }
      for (let j = 0; j < count; j++) visit(picked[j], bar);
    }
  }

  /** Every row with its SR in tenths, with the weights of `use`. */
  each(visit: (row: number, bar: number, tenths: number) => void): void {
    const { starts, penalty } = this.table;
    const { first, sum, known } = this;
    for (let bar = this.span.from; bar < this.span.to; bar++) {
      for (let row = starts[bar]; row < starts[bar + 1]; row++) visit(row, bar, Math.round(tenthsOf(sum[row - first], known[row - first], penalty[row])));
    }
  }
}

/** SR × 10, not rounded yet. */
const tenthsOf = (sum: number, known: number, penalty: number) => Math.max(0, (known > 0 ? (100 * sum) / known : 0) - penalty) * 10;

/**
 * Coordinate search over the grid: from each start, the one step of 5 points from one component to another that gains most,
 * until none gains. The goal is the average R of the top of every moment.
 */
function fit(table: Table, mode: Mode, goal: Goal, span: Span, topN: number, starts: readonly Units[]): { units: Units; value: number } {
  const scorer = new Scorer(table, mode, span, topN);
  const { r } = table.by[mode];
  const { cost } = table;
  const value = (less?: number, more?: number) => {
    let n = 0;
    let sum = 0;
    scorer.top((row) => {
      const x = goal === "net" ? r[row] : r[row] + cost[row];
      if (x !== x) return;
      n++;
      sum += x;
    }, less, more);
    return n > 0 ? sum / n : -Infinity;
  };
  let best: { units: Units; value: number } | null = null;
  for (const start of starts) {
    let units = [...start];
    scorer.use(units);
    let reached = value();
    for (;;) {
      let move: { less: number; more: number; value: number } | null = null;
      for (let less = 0; less < WIDTH; less++) {
        if (units[less] === 0) continue;
        for (let more = 0; more < WIDTH; more++) {
          if (more === less) continue;
          const v = value(less, more);
          if (v > (move?.value ?? reached) + 1e-9) move = { less, more, value: v };
        }
      }
      if (!move) break;
      units = units.with(move.less, units[move.less] - 1);
      units[move.more]++;
      reached = move.value;
      scorer.use(units);
    }
    if (!best || reached > best.value + 1e-9) best = { units, value: reached };
  }
  return best!;
}

/** Averages of some entries, after and before costs. */
class Stats {
  private readonly net = new DailyMean();
  private readonly gross = new DailyMean();
  private takes = 0;

  constructor(private readonly table: Table, private readonly mode: Mode) {}

  add(row: number, bar: number): void {
    const { r, outcome } = this.table.by[this.mode];
    if (Number.isNaN(r[row])) return;
    const t = this.table.from + bar * BAR_MS;
    this.net.add(t, r[row]);
    this.gross.add(t, r[row] + this.table.cost[row]);
    if (outcome[row] === 1) this.takes++;
  }

  get value(): RatingCalibrationStats {
    const { net, gross, takes } = this;
    if (net.count === 0) return { n: 0, hitRate: 0, avgR: 0, seR: null, grossR: 0, grossSeR: null };
    return { n: net.count, hitRate: takes / net.count, avgR: net.mean, seR: net.error, grossR: gross.mean, grossSeR: gross.error };
  }
}

/** Average R of the top at every moment of a span: what is needed to compare two choices moment by moment. */
function topByBar(table: Table, mode: Mode, units: Units, span: Span, topN: number, ...stats: Stats[]): Float64Array {
  const sums = new Float64Array(span.to - span.from);
  const counts = new Int32Array(span.to - span.from);
  const scorer = new Scorer(table, mode, span, topN);
  scorer.use(units);
  const { r } = table.by[mode];
  scorer.top((row, bar) => {
    for (const each of stats) each.add(row, bar);
    if (Number.isNaN(r[row])) return;
    sums[bar - span.from] += r[row];
    counts[bar - span.from]++;
  });
  return sums.map((sum, i) => sum / counts[i]); // NaN without a trade
}

/** The training and test periods as bars from the start of the run. A trade of the training must be over before the test begins. */
export function walkForward({ from, to, horizonBars }: Pick<BacktestParams, "from" | "to" | "horizonBars">): { train: Span; test: Span }[] {
  const [train, test] = [CFG.walkForward.trainDays, CFG.walkForward.testDays].map((days) => (days * DAY_MS) / BAR_MS);
  const bars = Math.floor((to - from) / BAR_MS);
  const out: { train: Span; test: Span }[] = [];
  for (let start = 0; start + train + test <= bars; start += test) {
    out.push({ train: { from: start, to: start + train - horizonBars }, test: { from: start + train, to: start + train + test } });
  }
  return out;
}

/** Deciles of SR over the rows that `each` visits (PRD §12.4). Equal SR is never split, so a decile may be missing. */
function deciles(table: Table, mode: Mode, each: (visit: (row: number, bar: number, tenths: number) => void) => void): BacktestDecile[] {
  const { r } = table.by[mode];
  const counts = new Int32Array(TENTHS);
  let total = 0;
  each((row, _, tenths) => {
    if (Number.isNaN(r[row])) return;
    counts[tenths]++;
    total++;
  });
  const decileOf = new Uint8Array(TENTHS);
  const bounds = new Map<number, { from: number; to: number; stats: Stats }>();
  for (let tenths = 0, before = 0; tenths < TENTHS; tenths++) {
    if (counts[tenths] === 0) continue;
    const decile = Math.floor((before * 10) / total) + 1;
    decileOf[tenths] = decile;
    before += counts[tenths];
    const known = bounds.get(decile);
    if (known) known.to = tenths / 10;
    else bounds.set(decile, { from: tenths / 10, to: tenths / 10, stats: new Stats(table, mode) });
  }
  each((row, bar, tenths) => bounds.get(decileOf[tenths])?.stats.add(row, bar));
  return [...bounds].map(([decile, { from, to, stats }]) => {
    const { n, hitRate, avgR, seR, grossR, grossSeR } = stats.value;
    return { decile, n, hitRate, expectancyR: avgR, seR, grossR, grossSeR, from, to };
  });
}

/** Whether the deciles are what a calibrated rating should give (PRD §12.4). */
export function judgeDeciles(rows: readonly BacktestDecile[]): Pick<RatingCalibration["verdict"], "monotonic" | "topPositive"> {
  const enough = rows.length > 1 && rows.every((row) => row.n >= CFG.minEvents);
  const first = rows[0];
  const last = rows.at(-1);
  const grows = (value: (row: BacktestDecile) => number) => rows.every((row, i) => i === 0 || value(row) >= value(rows[i - 1]));
  return {
    monotonic: enough && grows((row) => row.hitRate) && grows((row) => row.expectancyR) && last!.expectancyR > first.expectancyR,
    topPositive: enough && last!.seR != null && last!.expectancyR > 2 * last!.seR,
  };
}

export interface CalibrationInput {
  table: Table;
  params: Pick<BacktestParams, "from" | "to" | "horizonBars" | "topN" | "rating">;
  /** 0…1. */
  onProgress?: (part: number) => void;
}

/**
 * The walk-forward calibration of a run; null when no window or not the last 30 days have enough events. The weights of every
 * window are looked at only on the 7 days after the 30 they were fitted on; only the choice between the two Direction Modes
 * is made on those same weeks. The weights it proposes are fitted on the last 30 days, as the next step of the same procedure
 * would do: what was tested is the procedure, not they.
 */
export function calibrate({ table, params, onProgress }: CalibrationInput): RatingCalibration | null {
  const { topN, rating } = params;
  const own = toGrid(rating.weights);
  const ownMode: Mode = rating.directionMode === "meanReversion" ? "meanReversion" : "momentum";
  const steps = own.units.reduce((a, b) => a + b, 0);
  const even = toGrid({ eff: 1, cost: 0, act: 1, setup: 1, liq: 1, vol: 1, flow: 1, ind: 1 }).units;
  // both starts share out the same number of steps
  while (even.reduce((a, b) => a + b, 0) > steps) even[even.lastIndexOf(Math.max(...even))]--;
  const starts = [own.units, even];
  const bars = table.starts.length - 1;
  const windows = walkForward(params);
  const last: Span = { from: Math.max(0, bars - (CFG.walkForward.trainDays * DAY_MS) / BAR_MS), to: bars };
  /** The rating as it is: not on the grid, but as the trader has it. */
  const present: Units = FITTED.map((k) => rating.weights[k] / STEP);
  const perSpan = (mode: Mode, span: Span) => {
    const stats = new Stats(table, mode);
    topByBar(table, mode, present, span, topN, stats);
    return stats.value.n;
  };
  let done = 0;
  const work = MODES.length * (2 * windows.length + 1);
  const stepped = <T>(x: T): T => {
    onProgress?.(++done / work);
    return x;
  };

  const runs = MODES.map((mode) => {
    const [fitted, grossFitted, current, random] = [0, 1, 2, 3].map(() => new Stats(table, mode));
    const rows: (RatingCalibration["windows"][number] & { units: Units; test: Span; perBar: Float64Array })[] = [];
    const inSample = new Stats(table, mode);
    for (const { train, test } of windows) {
      if (perSpan(mode, train) < CFG.minEvents || perSpan(mode, test) < CFG.minEvents) {
        stepped(stepped(null));
        continue;
      }
      const { units } = stepped(fit(table, mode, "net", train, topN, starts));
      const gross = stepped(fit(table, mode, "gross", train, topN, starts));
      const [inThis, outThis] = [new Stats(table, mode), new Stats(table, mode)];
      topByBar(table, mode, units, train, topN, inThis, inSample);
      const perBar = topByBar(table, mode, units, test, topN, outThis, fitted);
      topByBar(table, mode, gross.units, test, topN, grossFitted);
      topByBar(table, mode, present, test, topN, current);
      for (let bar = test.from; bar < test.to; bar++) for (let row = table.starts[bar]; row < table.starts[bar + 1]; row++) random.add(row, bar);
      const at = (bar: number) => table.from + bar * BAR_MS;
      rows.push({
        from: at(test.from), to: at(test.to), weights: toWeights(units, own.cost), inSampleR: inThis.value.avgR, outOfSampleR: outThis.value.avgR,
        units, test, perBar,
      });
    }
    return { mode, rows, inSample, stats: { fitted: fitted.value, grossFitted: grossFitted.value, current: current.value, random: random.value } };
  });
  const usable = runs.filter((run) => run.rows.length > 0);
  if (usable.length === 0) return null;
  const chosen = usable.reduce((best, run) => (run.stats.fitted.avgR > best.stats.fitted.avgR ? run : best));

  // the coins may have left the Universe or the archive by the end: there is nothing to propose then
  if (perSpan(chosen.mode, last) < CFG.minEvents) return null;

  const gain = new DailyMean();
  for (const { test, perBar } of chosen.rows) {
    const now = topByBar(table, ownMode, present, test, topN);
    perBar.forEach((r, i) => { if (!Number.isNaN(r - now[i])) gain.add(table.from + (test.from + i) * BAR_MS, r - now[i]); });
  }
  const scored = (mode: Mode, unitsOf: (row: (typeof chosen.rows)[number]) => Units) => (visit: (row: number, bar: number, tenths: number) => void) => {
    for (const row of chosen.rows) {
      const scorer = new Scorer(table, mode, row.test, topN);
      scorer.use(unitsOf(row));
      scorer.each(visit);
    }
  };
  const fittedDeciles = deciles(table, chosen.mode, scored(chosen.mode, (row) => row.units));
  const inSampleR = chosen.inSample.value.avgR;
  const outOfSampleR = chosen.stats.fitted.avgR;
  const verdict = {
    ...judgeDeciles(fittedDeciles),
    better: gain.count > 0 && gain.error !== null && gain.mean > 2 * gain.error,
    overfit: inSampleR - outOfSampleR > CFG.calibration.maxGap * Math.abs(inSampleR),
  };
  const proposal = fit(table, chosen.mode, "net", last, topN, starts);
  const proposed = new Scorer(table, chosen.mode, last, topN);
  proposed.use(proposal.units);
  stepped(null);
  stepped(null);
  return {
    directionMode: chosen.mode, weights: toWeights(proposal.units, own.cost), current: { weights: { ...rating.weights }, directionMode: ownMode },
    modes: runs.map(({ mode, stats }) => ({ directionMode: mode, ...stats })),
    windows: chosen.rows.map(({ from, to, weights, inSampleR: a, outOfSampleR: b }) => ({ from, to, weights, inSampleR: a, outOfSampleR: b })),
    inSampleR, outOfSampleR, gainR: gain.mean, gainSeR: gain.error,
    scale: deciles(table, chosen.mode, (visit) => proposed.each(visit)).map(({ decile, from, to }) => ({ decile, from, to })),
    deciles: fittedDeciles, currentDeciles: deciles(table, ownMode, scored(ownMode, () => present)),
    verdict, passed: verdict.monotonic && verdict.topPositive && verdict.better,
  };
}
