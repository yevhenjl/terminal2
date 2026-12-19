import type Database from "better-sqlite3";
import type { Settings } from "@/lib/types";
import { defaultSettings, SETTINGS_KEYS, settingsSchema } from "./schema";

export class SettingsValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`invalid settings: ${issues.join("; ")}`);
    this.name = "SettingsValidationError";
  }
}

/**
 * The single source of truth for settings (PRD App. A): App. B defaults with the user's overrides on top.
 * Only overrides are stored, one row per top-level key, so a default that changes in a later version
 * reaches every key the trader never touched.
 */
export class SettingsStore {
  constructor(private readonly db: Database.Database) {}

  get(): Settings {
    const settings = defaultSettings();
    const rows = this.db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
    for (const { key, value } of rows) {
      if (!isSettingsKey(key)) continue; // a key from a newer version of the app
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        continue; // unreadable: keep the default
      }
      const result = settingsSchema[key].safeParse(parsed);
      if (result.success) Object.assign(settings, { [key]: result.data });
    }
    return settings;
  }

  /** Replaces each given top-level key as a whole; all-or-nothing. Returns the merged settings. */
  update(patch: Partial<Settings>): Settings {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
    const issues: string[] = [];
    const valid: [string, string][] = [];
    for (const [key, value] of entries) {
      if (!isSettingsKey(key)) {
        issues.push(`unknown key "${key}"`);
        continue;
      }
      const result = settingsSchema[key].safeParse(value);
      if (!result.success) issues.push(`${key}: ${result.error.issues.map((i) => i.message).join(", ")}`);
      else valid.push([key, JSON.stringify(result.data)]);
    }
    if (issues.length > 0) throw new SettingsValidationError(issues);

    const write = this.db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    const now = Date.now();
    this.db.transaction(() => { for (const [key, value] of valid) write.run(key, value, now); })();
    return this.get();
  }

  /** Drops the overrides of the given keys, so they read their defaults again. */
  reset(keys: (keyof Settings)[]): Settings {
    const drop = this.db.prepare("DELETE FROM settings WHERE key = ?");
    this.db.transaction(() => { for (const key of keys) drop.run(key); })();
    return this.get();
  }
}

function isSettingsKey(key: string): key is keyof Settings {
  return (SETTINGS_KEYS as string[]).includes(key);
}
