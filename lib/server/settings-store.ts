import type Database from "better-sqlite3";
import { openDb } from "@/lib/db/open";
import { SettingsStore } from "@/lib/settings/store";

// Next.js may load this module more than once (instrumentation vs route handlers); one connection per process
const KEY = Symbol.for("scalp-terminal.settings-store");
const DB_KEY = Symbol.for("scalp-terminal.db");
type WithStore = typeof globalThis & { [KEY]?: SettingsStore; [DB_KEY]?: Database.Database };

/** The process's one SQLite connection at `DB_PATH` (PRD App. C, default `./data/terminal.db`), migrated on open. */
export function settingsDb(): Database.Database {
  const g = globalThis as WithStore;
  return (g[DB_KEY] ??= openDb(process.env.DB_PATH || "./data/terminal.db"));
}

/** The server's settings, backed by the shared SQLite connection. */
export function settingsStore(): SettingsStore {
  const g = globalThis as WithStore;
  return (g[KEY] ??= new SettingsStore(settingsDb()));
}
