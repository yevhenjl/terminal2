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

  /**
   * The Signals of `kind` whose newest line since `sinceTs` is not `expired`: what was open when the server stopped.
   * One row per Signal (its newest line), oldest first.
   */
  open(kind: SignalKind, sinceTs: number): JournalRow[] {
    // `+id`: ordered by a bare `id` SQLite walks the whole table instead of taking the index on `ts`
    const rows = this.db.prepare("SELECT * FROM signals WHERE kind = ? AND ts >= ? ORDER BY +id").all(kind, sinceTs) as RawRow[];
    const last = new Map<string, RawRow>();
    for (const r of rows) last.set(r.signal_id, r);
    return [...last.values()].filter((r) => r.state !== "expired").map(toRow);
  }

  /** Every line of `kind` since a time, oldest first. */
  since(kind: SignalKind, sinceTs: number): JournalRow[] {
    return (this.db.prepare("SELECT * FROM signals WHERE kind = ? AND ts >= ? ORDER BY +id").all(kind, sinceTs) as RawRow[]).map(toRow);
  }

  /** The newest entries first; `symbol` narrows to one symbol. */
  recent(limit = 100, symbol?: string): JournalRow[] {
    const rows = (symbol
      ? this.db.prepare("SELECT * FROM signals WHERE symbol = ? ORDER BY id DESC LIMIT ?").all(symbol, limit)
      : this.db.prepare("SELECT * FROM signals ORDER BY id DESC LIMIT ?").all(limit)) as RawRow[];
    return rows.map(toRow);
  }
}

interface RawRow {
  id: number; signal_id: string; ts: number; symbol: string; kind: SignalKind; side: "long" | "short";
  event: "raised" | "state"; state: string; payload: string;
}

function toRow(r: RawRow): JournalRow {
  return {
    id: r.id, signalId: r.signal_id, ts: r.ts, symbol: r.symbol, kind: r.kind, side: r.side,
    event: r.event, state: r.state, payload: JSON.parse(r.payload) as unknown,
  };
}
