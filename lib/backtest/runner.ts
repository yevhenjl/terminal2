import { randomUUID } from "node:crypto";
import { DEFAULTS } from "@/config/defaults";
import { consoleLogger, type Logger } from "@/lib/log";
import { sameNumbers } from "@/lib/rating/calibration";
import type { SignalHistories } from "@/lib/signals/history";
import type { BacktestParams, BacktestReport, BacktestRunSummary, BacktestTrade } from "@/lib/types";
import { calibrationProblem, finishedPeriod } from "./params";
import { planHistories, type PlanHistories, type PlanSettings } from "./plan-history";
import { runBacktest, type RunOptions } from "./run";
import { signalHistories, type SignalSettings } from "./signal-history";
import type { BacktestStore } from "./store";

/** What the progress stream sends (PRD §12.5); after `done` or `error` nothing follows. */
export type BacktestProgress = Pick<BacktestReport, "runId" | "status" | "progress" | "error">;

export class BusyError extends Error {
  constructor(readonly runId: string) {
    super("a backtest is already running");
  }
}

export interface BacktestRunnerOptions {
  /** Opened with the first use. */
  store: () => BacktestStore;
  loader: RunOptions["loader"];
  topSymbols: () => Promise<string[]>;
  thread?: RunOptions["thread"];
  now?: () => number;
  log?: Logger;
}

interface Current {
  progress: BacktestProgress;
  abort: AbortController;
  finished: Promise<void>;
}

/** `work`, or the signal's reason as soon as it is aborted: a request may wait in the REST queue for long. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

/** The backtests of the server: at most one at a time (PRD §3), each kept in SQLite. */
export class BacktestRunner {
  private current: Current | null = null;
  /** How the last run ended: the database may not know it, when it was the database that failed. */
  private ended: BacktestProgress | null = null;
  private opened: BacktestStore | null = null;
  /** The answer of `planHistories` until a run ends or the settings change: it is asked every second. */
  private histories: { settings: PlanSettings; value: PlanHistories } | null = null;
  private readonly listeners = new Set<(progress: BacktestProgress) => void>();
  private readonly now: () => number;
  private readonly log: Logger;

  constructor(private readonly opts: BacktestRunnerOptions) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? consoleLogger;
  }

  /** Starts a run and returns its id at once. Throws {@link BusyError} while another one is going. */
  start(request: BacktestParams): string {
    if (this.current) throw new BusyError(this.current.progress.runId);
    const params = finishedPeriod(request, this.now());
    if (!params) throw new RangeError("За этот период ещё ни одна сделка не могла закрыться, нужен более ранний");
    const problem = calibrationProblem(params);
    if (problem) throw new RangeError(problem);
    const runId = randomUUID();
    this.store().create(runId, params, this.now());
    const abort = new AbortController();
    this.current = { progress: { runId, status: "running", progress: 0 }, abort, finished: Promise.resolve() };
    this.current.finished = this.run(runId, params, abort.signal);
    return runId;
  }

  progress(runId: string): BacktestProgress | null {
    const live = this.live(runId);
    if (live) return live;
    const report = this.store().report(runId);
    return report && { runId, status: report.status, progress: report.progress, ...(report.error !== undefined && { error: report.error }) };
  }

  /** What is known of a run without the database: the one that is going and the last that ended. */
  private live(runId: string): BacktestProgress | null {
    return [this.current?.progress, this.ended].find((progress) => progress?.runId === runId) ?? null;
  }

  report(runId: string): BacktestReport | null {
    const report = this.store().report(runId);
    return report && { ...report, ...this.progress(runId) };
  }

  /** The latest runs, newest first. */
  list(): BacktestRunSummary[] {
    return this.store().list(DEFAULTS.backtest.listedRuns).map((run) => ({ ...run, ...this.live(run.runId) }));
  }

  /** Its trades in the order of their entries, in chunks. */
  trades(runId: string, events: readonly string[] | null = null): Generator<BacktestTrade[]> {
    return this.store().trades(runId, events);
  }

  /** What the runs say of the Trade Plans that the terminal makes with these settings (PRD §10.7). */
  planHistories({ reversalWeights, takerFeeBps, impulseMode }: PlanSettings): PlanHistories {
    const settings: PlanSettings = { reversalWeights, takerFeeBps, impulseMode };
    if (!this.histories || !sameNumbers(this.histories.settings, settings)) {
      let value: PlanHistories = { long: null, short: null };
      try {
        value = planHistories(this.store().planHistories(DEFAULTS.backtest.listedRuns), settings);
      } catch (error) {
        this.log.warn("backtest: the history of the plans is not readable", { error: String(error) });
      }
      this.histories = { settings, value };
    }
    return this.histories.value;
  }

  /** What the runs say of the Signals at the trader's costs; asked for by the page, not every second. */
  signalHistories(settings: SignalSettings): SignalHistories {
    return signalHistories(this.store().signalRuns(DEFAULTS.backtest.listedRuns), settings);
  }

  /** Progress of every run from now on; returns the unsubscribe function. */
  onProgress(listener: (progress: BacktestProgress) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Ends the run if it is the one that is going and returns how it ended: `done` when its result was being written already.
   * Null for any other run; what is over is never deleted.
   */
  async cancel(runId: string): Promise<BacktestProgress | null> {
    if (this.current?.progress.runId !== runId) return null;
    await this.end("Прогон отменён");
    return this.progress(runId);
  }

  /** Ends the run that is going (the server stops). */
  stop(): Promise<void> {
    return this.end("Прогон прерван остановкой сервера");
  }

  private async end(reason: string): Promise<void> {
    this.current?.abort.abort(new Error(reason));
    await this.current?.finished;
  }

  private store(): BacktestStore {
    return (this.opened ??= this.opts.store());
  }

  private async run(runId: string, params: BacktestParams, signal: AbortSignal): Promise<void> {
    const started = this.now();
    let last: BacktestProgress;
    try {
      const symbols = params.symbols === "top50" ? await unlessAborted(this.opts.topSymbols(), signal) : params.symbols;
      const { trades, ...result } = await runBacktest({
        params, symbols, signal, loader: this.opts.loader, thread: this.opts.thread,
        onProgress: (progress) => this.publish({ runId, status: "running", progress }),
      });
      await this.store().finish(runId, { symbols, ...result }, trades, this.now());
      last = { runId, status: "done", progress: 1 };
      this.log.info("backtest: done", { runId, symbols: symbols.length, trades: trades.length, ms: this.now() - started });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.warn("backtest: failed", { runId, error: message });
      last = { runId, status: "error", progress: 0, error: message };
      try {
        this.store().fail(runId, message, this.now());
      } catch (storeError) {
        this.log.warn("backtest: the failure was not stored", { runId, error: String(storeError) });
      }
    }
    this.current = null;
    this.ended = last;
    this.histories = null;
    this.tell(last);
  }

  private publish(progress: BacktestProgress): void {
    // a worker that was ended may still have a message on its way
    if (this.current?.progress.runId !== progress.runId) return;
    this.current.progress = progress;
    this.tell(progress);
  }

  private tell(progress: BacktestProgress): void {
    for (const listener of [...this.listeners]) listener(progress);
  }
}
