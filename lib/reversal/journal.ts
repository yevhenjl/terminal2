import type Database from "better-sqlite3";
import type { Reversal, Side } from "@/lib/types";

/** `ended`: the Setup is over without a «Отмена»: its plan ran out, or the server stopped following the symbol. */
export type ReversalJournalState = Reversal["state"] | "ended";

/** One line of the `reversals` table (PRD §3, §10.7). */
export interface ReversalEntry {
  reversalId: string;
  /** Exchange time of the change, ms. */
  ts: number;
  symbol: string;
  side: Side;
  state: ReversalJournalState;
  e: number;
  payload: unknown;
}

interface RawRow {
  reversal_id: string; ts: number; symbol: string; side: Side; state: ReversalJournalState; e: number; payload: string;
}

/** Append-only: a line when a Setup begins, at every change of its state, and (the state repeated) when H23 told of it and TP1 was reached. */
export class ReversalJournal {
  private readonly insert: Database.Statement;

  constructor(private readonly db: Database.Database) {
    this.insert = db.prepare(
      "INSERT INTO reversals (reversal_id, ts, symbol, side, state, e, payload) VALUES (@reversalId, @ts, @symbol, @side, @state, @e, @payload)",
    );
  }

  record(entries: readonly ReversalEntry[]): void {
    if (entries.length === 0) return;
    this.db.transaction(() => {
      for (const e of entries) this.insert.run({ ...e, payload: JSON.stringify(e.payload) });
    })();
  }

  /** The newest line of every Setup that has one since `sinceTs`, oldest first. */
  latest(sinceTs: number): ReversalEntry[] {
    const rows = this.db.prepare(
      "SELECT * FROM reversals WHERE id IN (SELECT MAX(id) FROM reversals WHERE ts >= ? GROUP BY reversal_id) ORDER BY id",
    ).all(sinceTs) as RawRow[];
    return rows.map((r) => ({
      reversalId: r.reversal_id, ts: r.ts, symbol: r.symbol, side: r.side, state: r.state, e: r.e, payload: JSON.parse(r.payload) as unknown,
    }));
  }
}
