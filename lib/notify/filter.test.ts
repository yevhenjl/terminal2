import { expect, test } from "vitest";
import { defaultSettings } from "@/lib/settings/schema";
import type { PriceAlert, Signal } from "@/lib/types";
import { alertNotificationText, notificationText, shouldNotify, soundKind } from "./filter";

const notify = defaultSettings().notify;
const impulse = (over: Partial<Signal> = {}): Signal => ({ id: "i", ts: 1, symbol: "SOLUSDT", kind: "impulse5m", side: "long", movePct: 5.53, ...over });
const breakout = (over: Partial<Signal> = {}): Signal => ({
  id: "b", ts: 1, symbol: "ETHUSDT", kind: "breakout15m", side: "short", state: "breaking", level: 3000, strength: 78, ...over,
});

test("a Breakout passes at SR ≥ the threshold (70 by default), whatever its Breakout Strength", () => {
  expect(shouldNotify(breakout({ sr: 70, strength: 40 }), notify, [])).toBe(true);
  expect(shouldNotify(breakout({ sr: 69.9, strength: 95 }), notify, [])).toBe(false);
  expect(shouldNotify(breakout({ sr: 75 }), { ...notify, minSr: 80 }, [])).toBe(false);
  // an Impulse is not held back by a low SR (it nearly always carries «перегрет»)
  expect(shouldNotify(impulse({ sr: 10 }), notify, [])).toBe(true);
});

test("a Breakout without SR (not rated) falls back to Breakout Strength ≥ the threshold", () => {
  expect(notify.minSr).toBe(70);
  expect(shouldNotify(impulse(), notify, [])).toBe(true);
  expect(shouldNotify(breakout({ strength: 70 }), notify, [])).toBe(true);
  expect(shouldNotify(breakout({ strength: 69.9 }), notify, [])).toBe(false);
  expect(shouldNotify(breakout({ strength: undefined }), notify, [])).toBe(false);
  expect(shouldNotify(breakout({ strength: 75 }), { ...notify, minSr: 80 }, [])).toBe(false);
});

test("«только избранное» lets through only favorites, Impulse included", () => {
  const favs = { ...notify, favoritesOnly: true };
  expect(shouldNotify(impulse(), favs, ["BTCUSDT"])).toBe(false);
  expect(shouldNotify(impulse(), favs, ["SOLUSDT"])).toBe(true);
  expect(shouldNotify(breakout(), favs, ["ETHUSDT"])).toBe(true);
  expect(shouldNotify(breakout({ strength: 50 }), favs, ["ETHUSDT"])).toBe(false);
});

test("sounds: Impulse has its own, a Breakout sounds by its side", () => {
  expect(soundKind(impulse({ side: "short" }))).toBe("impulse");
  expect(soundKind(breakout({ side: "long" }))).toBe("long");
  expect(soundKind(breakout({ side: "short" }))).toBe("short");
});

test("notification text names the symbol, direction and the number that matters", () => {
  expect(notificationText(impulse())).toEqual({ title: "SOLUSDT ▲", body: "Импульс ≥5%/5m +5.53%" });
  expect(notificationText(impulse({ side: "short", movePct: -6.1 }))).toEqual({ title: "SOLUSDT ▼", body: "Импульс ≥5%/5m -6.10%" });
  expect(notificationText(breakout({ strength: 78.4 }))).toEqual({ title: "ETHUSDT ▼", body: "Пробой 15m вниз · сила 78" });
  expect(notificationText(breakout({ state: "confirmed", side: "long", strength: 81 })).body).toBe("Пробой 15m подтверждён вверх · сила 81");
  expect(notificationText(breakout({ sr: 73.6, strength: 78 })).body).toBe("Пробой 15m вниз · SR 74 · сила 78");
  expect(notificationText(impulse({ sr: 41.2 })).body).toBe("Импульс ≥5%/5m +5.53% · SR 41");
});

test("an alert's notification names the symbol, the direction, the level and what crossed it", () => {
  const alert: PriceAlert = { id: "a", symbol: "BTCUSDT", kind: "cross", trigger: "tick", repeat: false, price: 45_000, createdTs: 0, active: false };
  const firing = { ts: 1, id: "a:0", alert, side: "long" as const, price: 45_001.5 };
  const tick = alertNotificationText(firing);
  expect(tick.title).toContain("BTCUSDT ▲");
  expect(tick.body).toContain("45000");
  expect(alertNotificationText({ ...firing, side: "short", alert: { ...alert, trigger: "close", tf: "15m" } }).title).toContain("▼");
});
