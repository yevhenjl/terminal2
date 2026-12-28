import { expect, test } from "vitest";
import { tfForHotkey } from "./hotkeys";

const press = (key: string, over: Partial<Parameters<typeof tfForHotkey>[0]> = {}) =>
  tfForHotkey({ key, ctrlKey: false, metaKey: false, altKey: false, targetIsEditable: false, ...over });

test("1 2 3 4 select 1m 5m 15m 1h (PRD §4)", () => {
  expect(["1", "2", "3", "4", "5"].map((k) => press(k))).toEqual(["1m", "5m", "15m", "1h", "4h"]);
});

test("other keys select nothing", () => {
  expect(press("6")).toBeNull();
  expect(press("a")).toBeNull();
});

test("typing into a field or using a browser shortcut does not switch the timeframe", () => {
  expect(press("2", { targetIsEditable: true })).toBeNull();
  expect(press("2", { ctrlKey: true })).toBeNull();
  expect(press("2", { metaKey: true })).toBeNull();
  expect(press("2", { altKey: true })).toBeNull();
});
