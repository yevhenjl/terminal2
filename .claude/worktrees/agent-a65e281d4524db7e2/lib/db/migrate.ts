import type Database from "better-sqlite3";

export interface Migration {
  /** Ascending, never reused; an applied migration is never edited, a change is a new migration. */
  id: number;
  sql: string;
}

// PRD §3 «Хранилище»: each table is created by the migration of the ticket that introduces it
export const MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    // One row per overridden top-level Settings key; `value` is JSON. A key with no row uses its default.
    sql: `CREATE TABLE settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  },
];

/** Applies the migrations that have not run yet, each in its own transaction. Safe to call on every start. */
export function migrate(db: Database.Database, migrations: readonly Migration[] = MIGRATIONS): void {
  db.exec("CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const applied = new Set((db.prepare("SELECT id FROM migrations").all() as { id: number }[]).map((r) => r.id));
  const record = db.prepare("INSERT INTO migrations (id, applied_at) VALUES (?, ?)");
  for (const m of [...migrations].sort((a, b) => a.id - b.id)) {
    if (applied.has(m.id)) continue;
    db.transaction(() => {
      db.exec(m.sql);
      record.run(m.id, Date.now());
    })();
  }
}
