import type Database from "better-sqlite3";
import type { SignalKind } from "@/lib/types";

/** One line of the `signals` journal (PRD §10.4). */
export interface JournalEntry {
  signalId: string;
  /** Exchange time of the event, ms. */
  ts: number;
  symbol: string;
  kind: SignalKind;
  side: "long" | "short";
  /** `raised`: a new Signal; `state`: a state change of an existing one. */
  event: "raised" | "state";
  state: string;
  payload: unknown;
}

export interface JournalRow extends Omit<JournalEntry, "payload"> {
  id: number;
  payload: unknown;
}

/** The `signals` table: append-only, written by the screener every time a Signal appears or changes state. */
export class SignalJournal {
  private readonly insert: Database.Statement;

  constructor(private readonly db: Database.Database) {
    this.insert = db.prepare(
      `INSERT INTO signals (signal_id, ts, symbol, kind, side, event, state, payload)
       VALUES (@signalId, @ts, @symbol, @kind, @side, @event, @state, @payload)`,
    );
  }

  /** Appends the entries in one transaction (one second of the screener is one write). */
  record(entries: readonly JournalEntry[]): void {
    if (entries.length === 0) return;
    this.db.transaction(() => {
      for (const e of entries) this.insert.run({ ...e, payload: JSON.stringify(e.payload) });
    })();
  }

  /** The newest entries first; `symbol` narrows to one symbol. */
  recent(limit = 100, symbol?: string): JournalRow[] {
    const rows = (symbol
      ? this.db.prepare("SELECT * FROM signals WHERE symbol = ? ORDER BY id DESC LIMIT ?").all(symbol, limit)
      : this.db.prepare("SELECT * FROM signals ORDER BY id DESC LIMIT ?").all(limit)) as {
      id: number; signal_id: string; ts: number; symbol: string; kind: SignalKind; side: "long" | "short";
      event: "raised" | "state"; state: string; payload: string;
    }[];
    return rows.map((r) => ({
      id: r.id, signalId: r.signal_id, ts: r.ts, symbol: r.symbol, kind: r.kind, side: r.side,
      event: r.event, state: r.state, payload: JSON.parse(r.payload) as unknown,
    }));
  }
}
