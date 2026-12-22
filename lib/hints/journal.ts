import type Database from "better-sqlite3";
import type { Hint } from "@/lib/types";

/** A stored Hint: everything but its text, which is a template over the payload, and the candle of its marker. */
export type StoredHint = Omit<Hint, "text" | "candleTime">;

interface RawRow {
  id: string; ts: number; symbol: string; tf: Hint["tf"] | null; rule_id: string; severity: Hint["severity"];
  event_id: string | null; payload: string;
}

/** The `hints` table (PRD §11.4): every Hint once, by its id. */
export class HintJournal {
  private readonly insert: Database.Statement;

  constructor(private readonly db: Database.Database) {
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
    })();
  }

  /** The newest Hints first. */
  recent(limit = 100): StoredHint[] {
    const rows = this.db.prepare("SELECT * FROM hints ORDER BY ts DESC, rowid DESC LIMIT ?").all(limit) as RawRow[];
    return rows.map((r) => ({
      id: r.id, ts: r.ts, symbol: r.symbol, ruleId: r.rule_id, severity: r.severity,
      payload: JSON.parse(r.payload) as Hint["payload"],
      ...(r.tf !== null && { tf: r.tf }), ...(r.event_id !== null && { eventId: r.event_id }),
    }));
  }
}
