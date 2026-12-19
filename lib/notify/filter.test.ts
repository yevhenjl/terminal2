import { expect, test } from "vitest";
import { defaultSettings } from "@/lib/settings/schema";
import type { Signal } from "@/lib/types";
import { notificationText, shouldNotify, soundKind } from "./filter";

const notify = defaultSettings().notify;
const impulse = (over: Partial<Signal> = {}): Signal => ({ id: "i", ts: 1, symbol: "SOLUSDT", kind: "impulse5m", side: "long", movePct: 5.53, ...over });
const breakout = (over: Partial<Signal> = {}): Signal => ({
  id: "b", ts: 1, symbol: "ETHUSDT", kind: "breakout15m", side: "short", state: "breaking", level: 3000, strength: 78, ...over,
});

test("a new Impulse always passes; a Breakout only at Breakout Strength ≥ the threshold (70 by default)", () => {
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
});
