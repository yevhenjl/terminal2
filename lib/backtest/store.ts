import { setImmediate } from "node:timers/promises";
import type Database from "better-sqlite3";
import type { BacktestMetrics, BacktestParams, BacktestReport, BacktestRunSummary, BacktestTrade } from "@/lib/types";
import type { PlanHistories } from "./plan-history";
import type { RunTrade } from "./session";
import type { SignalRun } from "./signal-history";

// Trades written in one transaction or read at once; between two chunks the screener, on the same thread, gets its turn
const CHUNK = 5000;

interface RunRow {
  id: string;
  status: BacktestReport["status"];
  params: string;
  report: string | null;
  error: string | null;
}

/** What is written once a run is over. */
export type StoredReport = Pick<BacktestReport, "symbols" | "metrics" | "grid" | "calibration" | "rating" | "reversal" | "disabled" | "gaps" | "skipped" | "warnings">;

const EMPTY: StoredReport = { symbols: [], metrics: {}, grid: [], calibration: [], rating: null, reversal: null, disabled: [], gaps: [], skipped: { unfinished: 0, hole: 0, noAtr: 0, unfilled: 0 }, warnings: [] };

/** `backtest_runs` and `backtest_trades` (PRD §12.5). */
export class BacktestStore {
  constructor(private readonly db: Database.Database) {
    // a run lives in its process: what the last one left unfinished will not go on
    db.exec("DELETE FROM backtest_trades WHERE run_id IN (SELECT id FROM backtest_runs WHERE status IN ('queued', 'running'))");
    db.prepare("UPDATE backtest_runs SET status = 'error', error = ? WHERE status IN ('queued', 'running')")
      .run("Прогон прерван остановкой сервера");
  }

  create(id: string, params: BacktestParams, ts: number): void {
    this.db.prepare("INSERT INTO backtest_runs (id, created_ts, status, params) VALUES (?, ?, 'running', ?)").run(id, ts, JSON.stringify(params));
  }

  async finish(id: string, report: StoredReport, trades: readonly RunTrade[], ts: number): Promise<void> {
    const insert = this.db.prepare(`INSERT INTO backtest_trades
      (run_id, seq, symbol, event, side, signal_ts, entry_ts, entry, exit_ts, exit, atr, outcome, r, strength)
      VALUES (@runId, @seq, @symbol, @event, @side, @signalTs, @entryTs, @entry, @exitTs, @exit, @atr, @outcome, @r, @strength)`);
    const write = this.db.transaction((from: number) => {
      for (let seq = from; seq < Math.min(from + CHUNK, trades.length); seq++) insert.run({ ...trades[seq], runId: id, seq });
    });
    for (let from = 0; from < trades.length; from += CHUNK) {
      write(from);
      await setImmediate();
    }
    this.db.prepare("UPDATE backtest_runs SET status = 'done', finished_ts = ?, report = ? WHERE id = ?").run(ts, JSON.stringify(report), id);
  }

  fail(id: string, error: string, ts: number): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM backtest_trades WHERE run_id = ?").run(id);
      this.db.prepare("UPDATE backtest_runs SET status = 'error', finished_ts = ?, error = ? WHERE id = ?").run(ts, error, id);
    })();
  }

  /** The report of a run; `progress` is 1 when it is done and 0 otherwise, the runner knows better. */
  report(id: string): BacktestReport | null {
    const row = this.db.prepare("SELECT id, status, params, report, error FROM backtest_runs WHERE id = ?").get(id) as RunRow | undefined;
    if (!row) return null;
    return {
      runId: row.id, params: JSON.parse(row.params) as BacktestParams, status: row.status, progress: row.status === "done" ? 1 : 0,
      ...(row.error !== null && { error: row.error }),
      // the reports of older versions lack what was added since
      ...EMPTY, ...(row.report !== null && (JSON.parse(row.report) as Partial<StoredReport>)),
    };
  }

  /** The latest runs, newest first. */
  list(limit: number): BacktestRunSummary[] {
    const rows = this.db.prepare(`SELECT id, created_ts AS createdTs, status, params, error, json_extract(report, '$.metrics') AS metrics
      FROM backtest_runs ORDER BY created_ts DESC, rowid DESC LIMIT ?`).all(limit) as (Omit<RunRow, "report"> & { createdTs: number; metrics: string | null })[];
    return rows.map(({ id, createdTs, status, params, error, metrics }) => ({
      runId: id, createdTs, status, progress: status === "done" ? 1 : 0, ...(error !== null && { error }),
      params: JSON.parse(params) as BacktestParams,
      n: metrics === null ? 0 : Object.values(JSON.parse(metrics) as Record<string, BacktestMetrics>).reduce((sum, m) => sum + m.n, 0),
    }));
  }

  /** What the finished runs of the Reversal Setups say of their plans, newest first. */
  planHistories(limit: number): { params: BacktestParams; history: PlanHistories }[] {
    const rows = this.db.prepare(`SELECT params, json_extract(report, '$.reversal.history') AS history FROM backtest_runs
      WHERE status = 'done' AND history IS NOT NULL ORDER BY created_ts DESC, rowid DESC LIMIT ?`).all(limit) as { params: string; history: string }[];
    return rows.map(({ params, history }) => ({ params: JSON.parse(params) as BacktestParams, history: JSON.parse(history) as PlanHistories }));
  }

  /** What the finished runs say of the Impulses and of the confirmed Breakouts, newest first. */
  signalRuns(limit: number): SignalRun[] {
    const rows = this.db.prepare(`SELECT params, json_array_length(report, '$.symbols') AS coins, json_extract(report, '$.metrics.impulse5m') AS impulse,
      json_extract(report, '$.metrics."breakout15m:confirmed"') AS breakout FROM backtest_runs
      WHERE status = 'done' AND (impulse IS NOT NULL OR breakout IS NOT NULL) ORDER BY created_ts DESC, rowid DESC LIMIT ?`)
      .all(limit) as { params: string; coins: number; impulse: string | null; breakout: string | null }[];
    const metrics = (json: string | null) => (json === null ? null : (JSON.parse(json) as BacktestMetrics));
    return rows.map(({ params, coins, impulse, breakout }) =>
      ({ params: JSON.parse(params) as BacktestParams, coins, impulse5m: metrics(impulse), breakout15m: metrics(breakout) }));
  }

  /** The trades of a run in the order of their entries, a chunk at a time: a run may have millions. Of all events or of `events` only. */
  *trades(id: string, events: readonly string[] | null = null): Generator<BacktestTrade[]> {
    const { count } = this.db.prepare("SELECT COALESCE(MAX(seq) + 1, 0) AS count FROM backtest_trades WHERE run_id = ?").get(id) as { count: number };
    const chunk = this.db.prepare(`SELECT run_id AS runId, symbol, event, side, signal_ts AS signalTs, entry_ts AS entryTs, entry,
      exit_ts AS exitTs, exit, atr, outcome, r, strength FROM backtest_trades WHERE run_id = ? AND seq >= ? AND seq < ?
      ${events ? "AND event IN (SELECT value FROM json_each(?))" : ""} ORDER BY seq`);
    for (let from = 0; from < count; from += CHUNK) {
      const trades = chunk.all(id, from, from + CHUNK, ...(events ? [JSON.stringify(events)] : [])) as BacktestTrade[];
      if (trades.length > 0) yield trades;
    }
  }
}
