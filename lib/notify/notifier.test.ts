import { expect, test, vi } from "vitest";
import { defaultSettings } from "@/lib/settings/schema";
import type { Settings, Signal } from "@/lib/types";
import { SignalNotifier, type NotifyEnv, type Permission } from "./notifier";

const signal = (over: Partial<Signal> = {}): Signal => ({ id: "s1", ts: 1, symbol: "SOLUSDT", kind: "impulse5m", side: "long", movePct: 5.5, ...over });

function setup(opts: { focused?: boolean; permission?: Permission; notify?: Partial<Settings["notify"]>; favorites?: string[]; unlocked?: boolean } = {}) {
  const state = { focused: opts.focused ?? false, permission: opts.permission ?? "granted", notify: { ...defaultSettings().notify, ...opts.notify }, favorites: opts.favorites ?? [] };
  const shown: { title: string; body: string; tag: string; onClick: () => void }[] = [];
  const env: NotifyEnv = {
    hasFocus: () => state.focused,
    permission: () => state.permission,
    show: (title, o) => shown.push({ title, ...o }),
  };
  const play = vi.fn(() => opts.unlocked ?? true);
  const onOpen = vi.fn();
  const notifier = new SignalNotifier(env, { play }, () => ({ notify: state.notify, favorites: state.favorites }), onOpen);
  return { notifier, state, shown, play, onOpen };
}

test("a notification only when the tab is not focused; the sound either way", () => {
  const { notifier, state, shown, play } = setup();
  expect(notifier.handle(signal({ id: "a" }))).toEqual({ sound: true, notification: true });
  expect(shown[0]).toMatchObject({ title: "SOLUSDT ▲", tag: "a:" });
  state.focused = true;
  expect(notifier.handle(signal({ id: "b" }))).toEqual({ sound: true, notification: false });
  expect(shown).toHaveLength(1);
  expect(play).toHaveBeenCalledTimes(2);
  expect(play).toHaveBeenLastCalledWith("impulse", 0.6);
});

test("no notification without permission or with browser notifications off", () => {
  expect(setup({ permission: "default" }).notifier.handle(signal()).notification).toBe(false);
  expect(setup({ permission: "denied" }).notifier.handle(signal()).notification).toBe(false);
  expect(setup({ permission: "unsupported" }).notifier.handle(signal()).notification).toBe(false);
  expect(setup({ notify: { browser: false } }).notifier.handle(signal()).notification).toBe(false);
});

test("sound off (M) plays nothing; a locked player (no click yet) reports no sound", () => {
  const off = setup({ notify: { sound: false } });
  expect(off.notifier.handle(signal())).toEqual({ sound: false, notification: true });
  expect(off.play).not.toHaveBeenCalled();
  expect(setup({ unlocked: false }).notifier.handle(signal()).sound).toBe(false);
});

test("filters: weak Breakout and non-favorites stay silent; settings are read per signal", () => {
  const { notifier, state, shown, play } = setup();
  const weak = signal({ id: "w", kind: "breakout15m", side: "short", strength: 60, level: 10 });
  expect(notifier.handle(weak)).toEqual({ sound: false, notification: false });
  expect(notifier.handle(signal({ id: "x", kind: "breakout15m", side: "short", strength: 80, level: 10 }))).toEqual({ sound: true, notification: true });
  expect(play).toHaveBeenLastCalledWith("short", 0.6);
  state.notify = { ...state.notify, favoritesOnly: true };
  state.favorites = ["ETHUSDT"];
  expect(notifier.handle(signal({ id: "y" }))).toEqual({ sound: false, notification: false });
  expect(shown).toHaveLength(1);
});

test("the same Signal twice is handled once; a click on the notification opens the signal", () => {
  const { notifier, shown, onOpen } = setup();
  notifier.handle(signal());
  expect(notifier.handle(signal())).toEqual({ sound: false, notification: false });
  shown[0].onClick();
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "s1" }));
});

test("a Breakout's break and its confirmation are two events: a break below the threshold that confirms above it is notified once, at the confirmation", () => {
  const { notifier, shown } = setup();
  const b = { id: "br", kind: "breakout15m" as const, side: "long" as const, level: 10 };
  expect(notifier.handle(signal({ ...b, state: "breaking", strength: 65 })).notification).toBe(false);
  expect(notifier.handle(signal({ ...b, state: "confirmed", strength: 78 })).notification).toBe(true);
  expect(notifier.handle(signal({ ...b, state: "confirmed", strength: 78 })).notification).toBe(false);
  expect(shown.map((n) => n.body)).toEqual(["Пробой 15m подтверждён вверх · сила 78"]);
  const { notifier: n2, shown: s2 } = setup();
  n2.handle(signal({ ...b, state: "breaking", strength: 80 }));
  n2.handle(signal({ ...b, state: "confirmed", strength: 82 }));
  expect(s2).toHaveLength(2);
});
