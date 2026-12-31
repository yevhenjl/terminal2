import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { openDb } from "@/lib/db/open";
import { SettingsStore, SettingsValidationError } from "./store";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "settings-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const memoryStore = () => new SettingsStore(openDb(":memory:"));

test("an empty database yields the App. B defaults", () => {
  const settings = memoryStore().get();
  expect(settings.defaultTf).toBe("5m");
  expect(settings.riskUsdt).toBe(10);
  expect(settings.favorites).toEqual([]);
  expect(settings.layout).toBe("1x1");
  expect(settings.fibOrientation).toBe("extension");
  expect(settings.srWeights).toMatchObject({ eff: 20, cost: 15 });
  expect(settings.lastSymbol).toBe("BTCUSDT");
});

test("update overrides only the given keys and returns the merged settings", () => {
  const store = memoryStore();
  const result = store.update({ riskUsdt: 25, defaultTf: "15m" });
  expect(result.riskUsdt).toBe(25);
  expect(result.defaultTf).toBe("15m");
  expect(result.layout).toBe("1x1");
  expect(store.get()).toEqual(result);
});

test("overrides survive closing and reopening the database file", () => {
  const file = join(dir, "terminal.db");
  const first = openDb(file);
  new SettingsStore(first).update({ lastSymbol: "ETHUSDT", defaultTf: "1h", favorites: ["SOLUSDT", "BTCUSDT"] });
  first.close();

  const second = openDb(file);
  const settings = new SettingsStore(second).get();
  second.close();
  expect(settings.lastSymbol).toBe("ETHUSDT");
  expect(settings.defaultTf).toBe("1h");
  expect(settings.favorites).toEqual(["SOLUSDT", "BTCUSDT"]); // order is kept
});

test("a later update replaces the earlier value of the same key", () => {
  const store = memoryStore();
  store.update({ riskUsdt: 25 });
  store.update({ riskUsdt: 40 });
  expect(store.get().riskUsdt).toBe(40);
});

test("nested values are replaced as a whole, not merged", () => {
  const store = memoryStore();
  const notify = { browser: false, minSr: 80, favoritesOnly: true, sound: false, volume: 0.3 };
  expect(store.update({ notify }).notify).toEqual(notify);
});

test("`notify` as stored before ticket 46, with a Telegram switch in it, keeps the trader's other choices", () => {
  const store = memoryStore();
  const notify = { browser: false, minSr: 80, favoritesOnly: true, sound: false, volume: 0.3 };
  store.update({ notify: { ...notify, telegram: false } as never });
  expect(store.get().notify).toEqual(notify);
});

test("reset returns a key to its default", () => {
  const store = memoryStore();
  store.update({ riskUsdt: 25, layout: "2x2" });
  store.reset(["riskUsdt"]);
  expect(store.get().riskUsdt).toBe(10);
  expect(store.get().layout).toBe("2x2");
});

test("an invalid value is rejected and nothing from the same update is written", () => {
  const store = memoryStore();
  expect(() => store.update({ riskUsdt: 25, defaultTf: "2h" as never })).toThrow(SettingsValidationError);
  expect(store.get().riskUsdt).toBe(10);
});

test("rating thresholds: a NATR range out of order, a turnover under the Universe's floor and wild points are rejected", () => {
  const store = memoryStore();
  const base = store.get().srThresholds;
  expect(base).toMatchObject({ minQuoteVol24h: 20_000_000, maxSpreadBps: 10, chopThreshold: 61.8, penalties: { overheat: 15 } });
  expect(store.get().takerFeeBps).toBe(5);
  for (const srThresholds of [
    { ...base, natr5: { ...base.natr5, fullFromPct: 1.5 } },
    { ...base, minQuoteVol24h: 1_000_000 },
    { ...base, penalties: { ...base.penalties, chop: -10 } },
  ]) expect(() => store.update({ srThresholds })).toThrow(SettingsValidationError);
  const next = { ...base, natr5: { zeroBelowPct: 0.2, fullFromPct: 0.5, fullToPct: 0.5, zeroAbovePct: 2 } };
  expect(store.update({ srThresholds: next, takerFeeBps: 4.5 })).toMatchObject({ srThresholds: next, takerFeeBps: 4.5 });
});

test("an unknown key is rejected", () => {
  expect(() => memoryStore().update({ nope: 1 } as never)).toThrow(SettingsValidationError);
});

test("a stored value that no longer fits the schema falls back to the default for that key only", () => {
  const db = openDb(":memory:");
  const store = new SettingsStore(db);
  store.update({ riskUsdt: 25 });
  db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('defaultTf', '\"2h\"', 1)").run();
  db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('layout', '{broken', 1)").run();
  const settings = store.get();
  expect(settings.defaultTf).toBe("5m");
  expect(settings.layout).toBe("1x1");
  expect(settings.riskUsdt).toBe(25);
});

test("`telegram` stored before the three later switches keeps the trader's choices, with the switches on", () => {
  const db = openDb(":memory:");
  const old = { enabled: false, minSeverity: "warning", minSr: 40, favoritesOnly: true };
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('telegram', ?, 0)").run(JSON.stringify(old));
  const store = new SettingsStore(db);
  expect(store.get().telegram).toEqual({ ...old, likelyBreakout: true, levelRetest: true, slopingRetest: true, entryAdvice: false, wakingStrong: false, waking: false, btcFall: false });
  expect(store.update({ telegram: { ...store.get().telegram, levelRetest: false } }).telegram).toMatchObject({ ...old, levelRetest: false, slopingRetest: true });
});

test("`heatmap` stored before the 4h timeframe keeps the trader's choices, with 4h off", () => {
  const db = openDb(":memory:");
  const old = { "1m": true, "5m": false, "15m": true, "1h": false };
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('heatmap', ?, 0)").run(JSON.stringify(old));
  expect(new SettingsStore(db).get().heatmap).toEqual({ ...old, "4h": false });
});
