import type Database from "better-sqlite3";
import { DEFAULTS } from "@/config/defaults";
import type { Hint } from "@/lib/types";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A stored Hint: everything but its text, which is a template over the payload, and the candle of its marker. */
export type StoredHint = Omit<Hint, "text" | "candleTime">;

interface RawRow {
  id: string; ts: number; symbol: string; tf: Hint["tf"] | null; rule_id: string; severity: Hint["severity"];
  event_id: string | null; payload: string;
}

/**
 * The `hints` table (PRD §11.4): every Hint once, by its id. Rows older than `hints.retentionDays` are deleted, at most
 * once an hour.
 */
export class HintJournal {
  private readonly insert: Database.Statement;
  private readonly prune: Database.Statement;
  private prunedAt = -Infinity;

  constructor(private readonly db: Database.Database, private readonly retentionDays: number = DEFAULTS.hints.retentionDays) {
    this.prune = db.prepare("DELETE FROM hints WHERE ts < ?");
    this.insert = db.prepare(
      `INSERT OR IGNORE INTO hints (id, ts, symbol, tf, rule_id, severity, event_id, payload)
       VALUES (@id, @ts, @symbol, @tf, @ruleId, @severity, @eventId, @payload)`,
    );
  }

  record(hints: readonly Hint[]): void {
    if (hints.length === 0) return;
    this.db.transaction(() => {
      for (const { id, ts, symbol, tf, ruleId, severity, eventId, payload } of hints) {
        this.insert.run({ id, ts, symbol, tf: tf ?? null, ruleId, severity, eventId: eventId ?? null, payload: JSON.stringify(payload) });
      }
      // the earlier of the two clocks: neither a Hint from the future nor a replayed recording may delete what is recent
      const now = Math.min(Date.now(), Math.max(...hints.map((h) => h.ts)));
      if (now - this.prunedAt >= HOUR_MS) {
        this.prune.run(now - this.retentionDays * DAY_MS);
        this.prunedAt = now;
      }
    })();
  }

  /** When each rule last raised a Hint of each symbol and timeframe, from `sinceTs` on. */
  lastRaised(sinceTs: number): Pick<Hint, "ruleId" | "symbol" | "tf" | "ts">[] {
    const rows = this.db.prepare("SELECT rule_id, symbol, tf, MAX(ts) AS ts FROM hints WHERE ts >= ? GROUP BY rule_id, symbol, tf")
      .all(sinceTs) as Pick<RawRow, "rule_id" | "symbol" | "tf" | "ts">[];
    return rows.map((r) => ({ ruleId: r.rule_id, symbol: r.symbol, ts: r.ts, ...(r.tf !== null && { tf: r.tf }) }));
  }

  /** The newest Hints first. */
  recent(limit = 100): StoredHint[] {
    return (this.db.prepare("SELECT * FROM hints ORDER BY ts DESC, rowid DESC LIMIT ?").all(limit) as RawRow[]).map(stored);
  }

  /** The Hints of one rule from `sinceTs` on, oldest first. */
  since(ruleId: string, sinceTs: number): StoredHint[] {
    return (this.db.prepare("SELECT * FROM hints WHERE rule_id = ? AND ts >= ? ORDER BY ts, rowid").all(ruleId, sinceTs) as RawRow[]).map(stored);
  }
}

const stored = (r: RawRow): StoredHint => ({
  id: r.id, ts: r.ts, symbol: r.symbol, ruleId: r.rule_id, severity: r.severity,
  payload: JSON.parse(r.payload) as Hint["payload"],
  ...(r.tf !== null && { tf: r.tf }), ...(r.event_id !== null && { eventId: r.event_id }),
});
