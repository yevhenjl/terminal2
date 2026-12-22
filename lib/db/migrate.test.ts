import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { migrate, MIGRATIONS } from "./migrate";

const tables = (db: Database.Database) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);

test("migrate creates the settings, signals, rating_snapshots, liquidations, hints, alerts and reversals tables on an empty database", () => {
  const db = new Database(":memory:");
  migrate(db);
  expect(tables(db)).toContain("settings");
  expect(tables(db)).toContain("signals");
  expect(tables(db)).toContain("rating_snapshots");
  expect(tables(db)).toContain("liquidations");
  expect(tables(db)).toContain("hints");
  expect(tables(db)).toContain("alerts");
  expect(tables(db)).toContain("reversals");
});

test("migrate is idempotent: a second run changes nothing and keeps the data", () => {
  const db = new Database(":memory:");
  migrate(db);
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('riskUsdt', '25', 1)").run();
  migrate(db);
  migrate(db);
  expect(db.prepare("SELECT key, value FROM settings").all()).toEqual([{ key: "riskUsdt", value: "25" }]);
  const applied = db.prepare("SELECT id FROM migrations ORDER BY id").all() as { id: number }[];
  expect(applied.map((m) => m.id)).toEqual(MIGRATIONS.map((m) => m.id));
});

test("a migration that fails is rolled back and retried on the next run", () => {
  const db = new Database(":memory:");
  const broken = [{ id: 1, sql: "CREATE TABLE half (a); SELECT * FROM no_such_table;" }];
  expect(() => migrate(db, broken)).toThrow();
  expect(tables(db)).not.toContain("half");
  expect(() => migrate(db, [{ id: 1, sql: "CREATE TABLE half (a);" }])).not.toThrow();
  expect(tables(db)).toContain("half");
});
