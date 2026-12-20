import type Database from "better-sqlite3";
import type { RatingEvent } from "./events";

const MIN_MS = 60_000;

/**
 * `rating_snapshots` (PRD §10.6 step 5): the first recalculation of every minute writes its top 50 with all the
 * components, so SR can be checked on live data later. A minute with no recalculation (the server was down, no symbol
 * rated yet) has no snapshot.
 */
export class RatingSnapshots {
  private readonly insert: Database.Statement;
  private lastMinute = -Infinity;

  constructor(private readonly db: Database.Database) {
    this.insert = db.prepare(
      `INSERT INTO rating_snapshots (ts, rank, symbol, sr, sr_raw, side, d_source, payload)
       VALUES (@ts, @rank, @symbol, @sr, @srRaw, @side, @dSource, @payload)`,
    );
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
    })();
    return true;
  }
}
