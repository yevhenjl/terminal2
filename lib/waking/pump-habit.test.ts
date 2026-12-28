import { expect, test } from "vitest";
import type { PumpList, PumpRow } from "@/lib/pumps/events";
import { pumpHabits } from "./pump-habit";

const row = (symbol: string, strong: boolean) => ({ symbol, pumps: 26, strong }) as PumpRow;
const list = (over: Partial<PumpList>): PumpList => ({ ts: 1, rows: [row("PIPPINUSDT", true)], loaded: 500, total: 500, leftOut: 0, ...over });

test("a coin is on «Пампы», not on them, or not decided while a coin may still come to them", () => {
  let now = list({ ts: 0, rows: [], loaded: 0, total: 0 });
  const habit = pumpHabits(() => now);
  expect(habit("PIPPINUSDT")).toBeUndefined(); // no list yet

  now = list({ loaded: 60 }); // the first year is loading
  expect(habit("PIPPINUSDT")).toEqual({ pumps: 26, strong: true });
  expect(habit("LATEUSDT")).toBeUndefined();

  now = list({ leftOut: 3 }); // three coins miss their newest hours
  expect(habit("LATEUSDT")).toBeUndefined();

  now = list({});
  expect(habit("LATEUSDT")).toBeNull();
  now = list({ rows: [row("LATEUSDT", false)] });
  expect(habit("LATEUSDT")).toEqual({ pumps: 26, strong: false });
  expect(habit("PIPPINUSDT")).toBeNull();
});
