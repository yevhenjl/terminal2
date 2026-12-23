import { DEFAULTS } from "@/config/defaults";
import type { BacktestGridCell, BacktestMetrics, BacktestParams, BacktestReport, BacktestTrade, BreakoutState, RatingCalibration, ReversalReport, Side } from "@/lib/types";
import { BarrierSimulator, entryTimeOf, type Barriers, type Entry, type Outcomes, type Skip } from "./barriers";
import { Baseline } from "./baseline";
import { calibrate, RatingSnapshots, type Mode, type Snapshot } from "./calibration";
import { Benchmark } from "./benchmark";
import { compare, type Sample } from "./compare";
import { HintReplay } from "./hint-replay";
import { HINT_SIDES } from "./hint-sides";
import type { Minutes, SymbolHistory } from "./history";
import { metricsByEvent } from "./metrics";
import { byEntry, byText } from "./order";
import { GRID } from "./params";
import { SymbolRating, TopLists, type Rated } from "./rating-top";
import { replay, type Replayed } from "./replay";
import { ReversalStudy } from "./reversal-study";

export type RunTrade = Omit<BacktestTrade, "runId">;

/** To the worker: first `params`, then the `benchmark` if the run has one, the symbols one after another, then `finish`. */
export type SessionRequest =
  | { type: "params"; params: BacktestParams }
  | { type: "benchmark"; minutes: Minutes }
  | { type: "symbol"; history: SymbolHistory }
  | { type: "finish" };

export interface SessionResult {
  trades: RunTrade[];
  metrics: Record<string, BacktestMetrics>;
  grid: BacktestGridCell[];
  skipped: BacktestReport["skipped"];
  rating: RatingCalibration | null;
  reversal: ReversalReport | null;
}

/** From the worker: how far the current symbol is (0…1), that it is done, how far the calibration is, and the result after `finish`. */
export type SessionReply =
  | { type: "progress"; symbol: string; part: number }
  | { type: "symbolDone"; symbol: string }
  | { type: "calibrating"; part: number }
  | { type: "result"; result: SessionResult };

/** The Hints start this long before the period, so that its first ones already know their cooldowns. */
const HINT_LEAD_MS = 86_400_000;
const SIDES: readonly Side[] = ["long", "short"];
const TRADED: readonly BreakoutState[] = DEFAULTS.backtest.breakoutStates;

/** What a tracker's event is worth trading as, for the events the run asked for; null for the rest (the end of a row). */
export function entryOf({ kind, ts, event }: Exclude<Replayed, { kind: "reversal" }>, events: BacktestParams["events"]): Entry | null {
  if (kind === "hint") return { event: `hint:${event.hint.ruleId}`, side: event.side, signalTs: ts, strength: null };
  if (kind === "impulse5m") {
    return events.includes(kind) && event.type === "raised" ? { event: kind, side: event.row.side, signalTs: ts, strength: null } : null;
  }
  const { state, side, strength } = event.row;
  if (state === "expired") return null;
  // «Ложный пробой» is no trade of the Breakout, but its Hint warns of one
  if (state === "failed") return events.includes("hint") ? { event: "hint:H04", side: HINT_SIDES.H04.side({ side }), signalTs: ts, strength: null } : null;
  return events.includes(kind) && TRADED.includes(state) ? { event: `${kind}:${state}`, side, signalTs: ts, strength } : null;
}

/** A coin of a top list with its trade, or why it has none. */
type Picked = Rated & { trade: RunTrade | Skip; sample: Sample | null };

/** The work of the backtest's thread: replays symbols one by one and keeps their trades. Knows nothing of threads or files. */
export class BacktestSession {
  private setup: {
    params: BacktestParams; variants: readonly Barriers[]; baseline: Baseline | null; top: TopLists<Picked>; snapshots: RatingSnapshots | null;
    reversals: ReversalStudy | null;
  } | null = null;
  private benchmark: Benchmark | null = null;
  private trades: RunTrade[] = [];
  private readonly samples = new Map<string, Sample[]>();
  private readonly skipped = { unfinished: 0, hole: 0, noAtr: 0, unfilled: 0 };

  constructor(private readonly reply: (message: SessionReply) => void) {}

  handle(request: SessionRequest): void {
    if (request.type === "params") {
      const { params } = request;
      const { feeBps, makerFeeBps, slippageBps } = params;
      // the first one is the run's own, whose trades are listed
      const variants = [params, ...GRID.map((cell) => ({ ...cell, feeBps, makerFeeBps, slippageBps }))];
      this.setup = {
        params, variants, top: new TopLists(params.topN),
        // the last event enters at `to`
        baseline: params.baseline ? new Baseline(params.from, params.to, variants.length) : null,
        reversals: params.events.includes("reversal") ? new ReversalStudy(params, (reason) => { this.skipped[reason]++; }) : null,
        snapshots: params.calibrate && params.events.includes("ratingTop") ? new RatingSnapshots(params.from, params.to) : null,
      };
      return;
    }
    if (!this.setup) throw new Error("the parameters come first");
    if (request.type === "benchmark") this.benchmark = new Benchmark(request.minutes);
    else if (request.type === "symbol") this.run(request.history, this.setup);
    else this.reply({ type: "result", result: this.finish(this.setup) });
  }

  private run(history: SymbolHistory, { params, variants, baseline, top, snapshots, reversals }: NonNullable<typeof this.setup>): void {
    const { symbol, minutes } = history;
    const simulator = new BarrierSimulator(minutes, variants);
    const last = minutes.t.at(-1) ?? 0;
    const wants = (event: BacktestParams["events"][number]) => params.events.includes(event);
    const rating = wants("ratingTop") ? new SymbolRating(symbol, history.hourly, this.benchmark, params) : null;
    const inPeriod = (t: number) => t >= params.from && t < params.to;
    const empty = (): Outcomes => ({ r: new Float32Array(variants.length), outcome: new Int8Array(variants.length) });
    /** What an entry at the current bar gives on either side; null when there is none. */
    const scratch = { long: empty(), short: empty() };
    const ratings = snapshots?.coin(symbol) ?? null;
    const setups = reversals?.coin(history, this.benchmark) ?? null;
    /** Entries at which this coin itself is part of the baseline. */
    const counted = new Set<number>();
    const own: Sample[] = [];

    const take = (entry: Entry): { trade: RunTrade | Skip; sample: Sample | null } => {
      const entryTs = entryTimeOf(entry.signalTs);
      const outcomes = empty();
      const failed = simulator.outcomes(entryTs, entry.side, outcomes);
      const sample: Sample | null = failed ? null : { event: entry.event, side: entry.side, entryTs, outcomes, inBaseline: false };
      if (sample) own.push(sample);
      return { trade: simulator.trade(symbol, entry), sample };
    };

    replay(history, {
      // the direction and s_setup of the rating come from the Signals, whether or not they are measured themselves
      // and a Reversal Setup may begin with an Impulse
      impulse: wants("impulse5m") || rating !== null || setups !== null,
      breakout: wants("breakout15m") || wants("hint") || rating !== null,
      impulseMode: params.impulseMode,
      ...(wants("hint") && { hints: (oi) => new HintReplay(history, oi, this.benchmark, params.rating.thresholds.chopThreshold, params.from - HINT_LEAD_MS) }),
      ...(setups && { reversal: setups.reversal }),
      onDay: (day) => this.reply({ type: "progress", symbol, part: (day - history.from) / Math.max(1, last - history.from) }),
      onBar: (bar) => {
        if (setups && bar.inUniverse) setups.member(bar.t);
        const simulated = (baseline || ratings) && bar.inUniverse && bar.t >= params.from && bar.t <= params.to
          // the reasons for no entry are those of the coin and the moment, not of the side
          && !SIDES.map((side) => simulator.outcomes(bar.t, side, scratch[side])).some(Boolean);
        if (baseline && simulated) {
          for (const side of SIDES) baseline.add(bar.t, side, scratch[side]);
          counted.add(bar.t);
        }
        const rated = rating && inPeriod(bar.t) ? rating.at(bar) : null;
        if (rated && ratings) {
          const of = (mode: Mode): Snapshot => {
            const { side, components } = rated.modes[mode];
            return { components, r: simulated ? scratch[side].r[0] : NaN, outcome: simulated ? scratch[side].outcome[0] : 0 };
          };
          ratings.add({
            t: bar.t, penalty: rated.penalty, turnover: rated.turnover, costR: (simulated && simulator.costR(bar.t)) || 0,
            by: { momentum: of("momentum"), meanReversion: of("meanReversion") },
          });
        }
        if (rated) {
          top.offer(bar.t, rated, () => ({ ...rated, ...take({ event: "ratingTop", side: rated.side, signalTs: bar.t, strength: rated.sr }) }));
        }
      },
    }, (replayed) => {
      if (replayed.kind === "reversal") return setups?.trigger(replayed.event);
      // the days before the period only bring the state machines up to date
      if (!inPeriod(replayed.ts)) return;
      // a Hint may speak of any coin on the chart; the ones outside the Universe are not what the terminal is for
      if (replayed.kind === "hint" && !replayed.event.inUniverse) return;
      const entry = entryOf(replayed, params.events);
      if (entry) this.keep(take(entry));
    });
    ratings?.done();
    for (const sample of own) sample.inBaseline = counted.has(sample.entryTs);
    this.reply({ type: "symbolDone", symbol });
  }

  private keep({ trade, sample }: { trade: RunTrade | Skip; sample: Sample | null }): void {
    if (typeof trade === "string") this.skipped[trade]++;
    else this.trades.push(trade);
    if (!sample) return;
    const list = this.samples.get(sample.event);
    if (list) list.push(sample);
    else this.samples.set(sample.event, [sample]);
  }

  private finish({ params, baseline, top, snapshots, reversals }: NonNullable<typeof this.setup>): SessionResult {
    for (const picked of top.all()) this.keep(picked);
    this.trades.sort(byEntry);
    const metrics = metricsByEvent(this.trades, params);
    const grid: BacktestGridCell[] = [];
    for (const [event, samples] of [...this.samples].sort(([a], [b]) => byText(a, b))) {
      const listed = compare(samples, 0, baseline);
      if (listed) metrics[event] = { ...metrics[event], seR: listed.seR, baseline: listed.baseline };
      GRID.forEach((cell, i) => {
        const stats = compare(samples, i + 1, baseline);
        if (stats) grid.push({ event, ...cell, ...stats });
      });
    }
    // the calibration of E is a small part of the work when both are asked for
    const share = snapshots && reversals ? 0.8 : 1;
    const rating = snapshots && calibrate({ table: snapshots.table(), params, onProgress: (part) => this.reply({ type: "calibrating", part: share * part }) });
    const study = reversals?.finish((part) => this.reply({ type: "calibrating", part: snapshots ? share + (1 - share) * part : part })) ?? null;
    if (study) {
      Object.assign(metrics, study.metrics);
      this.trades = [...this.trades, ...study.trades].sort(byEntry);
    }
    return { trades: this.trades, metrics, grid, skipped: this.skipped, rating, reversal: study?.report ?? null };
  }
}
