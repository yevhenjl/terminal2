import { openDb } from "@/lib/db/open";
import { SettingsStore } from "@/lib/settings/store";

// Next.js may load this module more than once (instrumentation vs route handlers); one connection per process
const KEY = Symbol.for("scalp-terminal.settings-store");
type WithStore = typeof globalThis & { [KEY]?: SettingsStore };

/** The server's settings, backed by the SQLite file at `DB_PATH` (PRD App. C, default `./data/terminal.db`). */
export function settingsStore(): SettingsStore {
  const g = globalThis as WithStore;
  return (g[KEY] ??= new SettingsStore(openDb(process.env.DB_PATH || "./data/terminal.db")));
}
