import type Database from "better-sqlite3";
import { DEFAULTS } from "@/config/defaults";
import type { RatingEvent } from "./events";

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * `rating_snapshots` (PRD §10.6 step 5): the first recalculation of every minute writes its top 50 with all the
 * components, so SR can be checked on live data later. A minute with no recalculation (the server was down, no symbol
 * rated yet) has no snapshot; a minute already in the table (a restart within it) gets no second one. Rows older than
 * `rating.snapshotRetentionDays` are deleted once an hour (50 rows a minute would otherwise grow by ~70 MB a day).
 */
export class RatingSnapshots {
  private readonly insert: Database.Statement;
  private readonly prune: Database.Statement;
  private lastMinute: number;
  private prunedAt = -Infinity;

  constructor(private readonly db: Database.Database, private readonly retentionDays: number = DEFAULTS.rating.snapshotRetentionDays) {
    this.insert = db.prepare(
      `INSERT INTO rating_snapshots (ts, rank, symbol, sr, sr_raw, side, d_source, payload)
       VALUES (@ts, @rank, @symbol, @sr, @srRaw, @side, @dSource, @payload)`,
    );
    this.prune = db.prepare("DELETE FROM rating_snapshots WHERE ts < ?");
    const last = (db.prepare("SELECT MAX(ts) AS ts FROM rating_snapshots").get() as { ts: number | null }).ts;
    this.lastMinute = last === null ? -Infinity : Math.floor(last / MIN_MS);
  }

  /** Writes the event when it is the first of its minute and has rows; true when it wrote. */
  record(event: RatingEvent): boolean {
    const minute = Math.floor(event.ts / MIN_MS);
    if (minute <= this.lastMinute || event.rows.length === 0) return false;
    this.lastMinute = minute;
    this.db.transaction(() => {
      for (const { rank, symbol, sr, srRaw, side, dSource, ...rest } of event.rows) {
        this.insert.run({ ts: event.ts, rank, symbol, sr, srRaw, side, dSource, payload: JSON.stringify(rest) });
      }
      if (event.ts - this.prunedAt >= HOUR_MS) {
        this.prune.run(event.ts - this.retentionDays * DAY_MS);
        this.prunedAt = event.ts;
      }
    })();
    return true;
  }
}
