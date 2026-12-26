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
  {
    id: 2,
    // The Signal journal (PRD §10.4, T14): one row per Signal raised and per state change of it, so the
    // quality of signals can be checked and parameters tuned later. `state` is the Signal's state after
    // the event (Impulse: active / tail / expired; Breakout: preparing / breaking / confirmed / failed);
    // `payload` is the Signal's row as JSON at that moment.
    sql: `CREATE TABLE signals (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      signal_id TEXT NOT NULL,
      ts        INTEGER NOT NULL,
      symbol    TEXT NOT NULL,
      kind      TEXT NOT NULL,
      side      TEXT NOT NULL,
      event     TEXT NOT NULL,
      state     TEXT NOT NULL,
      payload   TEXT NOT NULL
    );
    CREATE INDEX signals_ts ON signals (ts);
    CREATE INDEX signals_symbol_ts ON signals (symbol, ts);
    CREATE INDEX signals_signal_id ON signals (signal_id)`,
  },
  {
    id: 3,
    // Scalp Rating snapshots (PRD §10.6 step 5, T28): once a minute the top 50 with every component, for checking SR
    // on live data and, later, for the AI. One row per symbol of the snapshot, all rows of a snapshot share `ts`;
    // `payload` is the rest of the row as JSON (components, points, penalties, features, reasons, signal).
    sql: `CREATE TABLE rating_snapshots (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      ts       INTEGER NOT NULL,
      rank     INTEGER NOT NULL,
      symbol   TEXT NOT NULL,
      sr       REAL NOT NULL,
      sr_raw   REAL NOT NULL,
      side     TEXT NOT NULL,
      d_source TEXT NOT NULL,
      payload  TEXT NOT NULL
    );
    CREATE INDEX rating_snapshots_ts ON rating_snapshots (ts);
    CREATE INDEX rating_snapshots_symbol_ts ON rating_snapshots (symbol, ts)`,
  },
  {
    id: 4,
    // Liquidations (PRD §8, T29): what `!forceOrder@arr` reported, summed per symbol, minute (`ts`, its open time) and
    // side (`long` = longs were liquidated). A lower bound: the stream sends one liquidation per symbol and second.
    sql: `CREATE TABLE liquidations (
      symbol TEXT NOT NULL,
      ts     INTEGER NOT NULL,
      side   TEXT NOT NULL,
      usdt   REAL NOT NULL,
      count  INTEGER NOT NULL,
      PRIMARY KEY (symbol, ts, side)
    ) WITHOUT ROWID;
    CREATE INDEX liquidations_ts ON liquidations (ts)`,
  },
  {
    id: 5,
    // Hints (PRD §11.4, T30): every Hint raised, the server's and the browser's, to check later how often each rule was
    // right. `id` is the Hint's own, so a repeated write changes nothing; `tf` is NULL for a rule without a timeframe;
    // `event_id` links a derived Hint to its Market Event. The text is a template over `payload` and is not stored.
    sql: `CREATE TABLE hints (
      id       TEXT PRIMARY KEY,
      ts       INTEGER NOT NULL,
      symbol   TEXT NOT NULL,
      tf       TEXT,
      rule_id  TEXT NOT NULL,
      severity TEXT NOT NULL,
      event_id TEXT,
      payload  TEXT NOT NULL
    );
    CREATE INDEX hints_ts ON hints (ts);
    CREATE INDEX hints_symbol_ts ON hints (symbol, ts);
    CREATE INDEX hints_rule_ts ON hints (rule_id, ts)`,
  },
  {
    id: 6,
    // Price Alerts (PRD §13.4). `trigger_on` is the alert's `trigger` (an SQL keyword), `side` / `touched` where the price
    // was last seen from the level (−1 below, 1 above, 0 unknown), `last_firing` its last Market Event as JSON.
    sql: `CREATE TABLE alerts (
      id          TEXT PRIMARY KEY,
      symbol      TEXT NOT NULL,
      kind        TEXT NOT NULL,
      trigger_on  TEXT NOT NULL,
      tf          TEXT,
      repeat      INTEGER NOT NULL,
      price       REAL NOT NULL,
      note        TEXT,
      created_ts  INTEGER NOT NULL,
      fired_ts    INTEGER,
      active      INTEGER NOT NULL,
      side        INTEGER NOT NULL DEFAULT 0,
      touched     INTEGER NOT NULL DEFAULT 0,
      last_firing TEXT
    );
    CREATE INDEX alerts_fired_ts ON alerts (fired_ts)`,
  },
  {
    id: 7,
    // Reversal Setups (PRD §3, §10.7): a line when one begins and at every change of its state; `state` is `ended` when it
    // is over without a «Отмена». A line may repeat the state: H23 was told, TP1 was reached. `reversal_id` is the Setup's own id, `payload` the row as sent, plus what a restart needs.
    sql: `CREATE TABLE reversals (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      reversal_id TEXT NOT NULL,
      ts          INTEGER NOT NULL,
      symbol      TEXT NOT NULL,
      side        TEXT NOT NULL,
      state       TEXT NOT NULL,
      e           REAL NOT NULL,
      payload     TEXT NOT NULL
    );
    CREATE INDEX reversals_ts ON reversals (ts);
    CREATE INDEX reversals_symbol_ts ON reversals (symbol, ts);
    CREATE INDEX reversals_reversal_id ON reversals (reversal_id)`,
  },
  {
    id: 8,
    // Backtests (PRD §12.5, T20): a run with its parameters and, once it is over, its report without the trades (JSON);
    // `status` as in `BacktestReport`. The trades of a run in the order of their entries.
    sql: `CREATE TABLE backtest_runs (
      id          TEXT PRIMARY KEY,
      created_ts  INTEGER NOT NULL,
      finished_ts INTEGER,
      status      TEXT NOT NULL,
      params      TEXT NOT NULL,
      report      TEXT,
      error       TEXT
    );
    CREATE INDEX backtest_runs_created_ts ON backtest_runs (created_ts);
    CREATE TABLE backtest_trades (
      run_id    TEXT NOT NULL,
      seq       INTEGER NOT NULL,
      symbol    TEXT NOT NULL,
      event     TEXT NOT NULL,
      side      TEXT NOT NULL,
      signal_ts INTEGER NOT NULL,
      entry_ts  INTEGER NOT NULL,
      entry     REAL NOT NULL,
      exit_ts   INTEGER NOT NULL,
      exit      REAL NOT NULL,
      atr       REAL NOT NULL,
      outcome   INTEGER NOT NULL,
      r         REAL NOT NULL,
      strength  REAL,
      PRIMARY KEY (run_id, seq)
    ) WITHOUT ROWID`,
  },
  {
    id: 9,
    // Hourly candles of a year for «Пампы» (PRD §10.10): one row per symbol and UTC day, `data` is 24 × (o, h, l, c, quote
    // turnover) as little-endian float32, NaN for an hour without a candle. `pump_history`: from when a symbol is loaded.
    sql: `CREATE TABLE pump_candles (
      symbol TEXT NOT NULL,
      day    INTEGER NOT NULL,
      data   BLOB NOT NULL,
      PRIMARY KEY (symbol, day)
    ) WITHOUT ROWID;
    CREATE TABLE pump_history (
      symbol  TEXT PRIMARY KEY,
      from_ts INTEGER NOT NULL
    ) WITHOUT ROWID`,
  },
  {
    id: 10,
    // Token unlocks for «Пампы» (PRD §10.10): the coin's id on CoinGecko (NULL: not found there) and the jumps of its circulating
    // supply in the last year as JSON; `checked_ts` is when they were asked for.
    sql: `CREATE TABLE pump_unlocks (
      symbol     TEXT PRIMARY KEY,
      coin_id    TEXT,
      jumps      TEXT NOT NULL,
      checked_ts INTEGER NOT NULL
    ) WITHOUT ROWID`,
  },
  {
    id: 11,
    // «Журнал»: the recorded plans of the manual calculator (`JournalTrade`), the whole of one in `data`. `compared`: the same
    // trade on other coins was counted
    sql: `CREATE TABLE trades (
      id         TEXT PRIMARY KEY,
      symbol     TEXT NOT NULL,
      created_ts INTEGER NOT NULL,
      state      TEXT NOT NULL,
      compared   INTEGER NOT NULL,
      data       TEXT NOT NULL
    );
    CREATE INDEX trades_created_ts ON trades (created_ts)`,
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
