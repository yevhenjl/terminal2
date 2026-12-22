import type Database from "better-sqlite3";
import { DEFAULTS } from "@/config/defaults";
import type { LiquidationMinute, SymbolLiquidationMinute } from "./events";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The `liquidations` table (PRD §8): one row per symbol, minute and side. Rows older than `liq.retentionDays` are
 * deleted, at most once an hour.
 */
export class LiquidationStore {
  private readonly upsert: Database.Statement;
  private readonly select: Database.Statement;
  private readonly prune: Database.Statement;
  private prunedAt = -Infinity;

  constructor(private readonly db: Database.Database, private readonly retentionDays: number = DEFAULTS.liq.retentionDays) {
    this.upsert = db.prepare(
      `INSERT INTO liquidations (symbol, ts, side, usdt, count) VALUES (@symbol, @t, @side, @usdt, @count)
       ON CONFLICT (symbol, ts, side) DO UPDATE SET usdt = usdt + excluded.usdt, count = count + excluded.count
       RETURNING symbol, ts AS t, side, usdt, count`,
    );
    this.select = db.prepare("SELECT ts AS t, side, usdt, count FROM liquidations WHERE symbol = ? ORDER BY ts, side");
    this.prune = db.prepare("DELETE FROM liquidations WHERE ts < ?");
  }

  /** Adds the increments to their minutes and returns the new totals (a minute continues across a restart). */
  add(increments: readonly SymbolLiquidationMinute[], now: number): SymbolLiquidationMinute[] {
    if (increments.length === 0) return [];
    return this.db.transaction(() => {
      const totals = increments.map((row) => this.upsert.get(row) as SymbolLiquidationMinute);
      if (now - this.prunedAt >= HOUR_MS) {
        // the age is counted from the newest liquidation when that is behind the clock: a replayed recording is days old
        const newest = Math.min(now, Math.max(...increments.map((row) => row.t)));
        this.prune.run(newest - this.retentionDays * DAY_MS);
        this.prunedAt = now;
      }
      return totals;
    })();
  }

  /** Every stored minute of a symbol, oldest first. */
  history(symbol: string): LiquidationMinute[] {
    return this.select.all(symbol) as LiquidationMinute[];
  }
}
