import type Database from "better-sqlite3";
import type { JournalTrade } from "./trade";

interface RawRow { data: string }
const fromRow = (r: RawRow) => JSON.parse(r.data) as JournalTrade;

/** The `trades` table: a row per recorded plan, the whole of it as JSON beside what is searched by. */
export class TradeStore {
  private readonly upsert: Database.Statement;

  constructor(readonly db: Database.Database) {
    this.upsert = db.prepare(
      `INSERT INTO trades (id, symbol, created_ts, state, compared, data) VALUES (@id, @symbol, @createdTs, @state, @compared, @data)
       ON CONFLICT (id) DO UPDATE SET state = excluded.state, compared = excluded.compared, data = excluded.data`,
    );
  }

  save(trade: JournalTrade): void {
    const { id, symbol, createdTs, state } = trade;
    this.upsert.run({ id, symbol, createdTs, state, compared: Number(trade.control !== null), data: JSON.stringify(trade) });
  }

  /** The newest first. */
  all(): JournalTrade[] {
    return (this.db.prepare("SELECT data FROM trades ORDER BY created_ts DESC, rowid DESC").all() as RawRow[]).map(fromRow);
  }

  /** Those that go on, and closed ones that were not compared yet. */
  unfinished(): JournalTrade[] {
    return (this.db.prepare("SELECT data FROM trades WHERE state IN ('waiting', 'open') OR (state = 'closed' AND compared = 0) ORDER BY created_ts, rowid").all() as RawRow[]).map(fromRow);
  }

  remove(id: string): boolean {
    return this.db.prepare("DELETE FROM trades WHERE id = ?").run(id).changes > 0;
  }
}
