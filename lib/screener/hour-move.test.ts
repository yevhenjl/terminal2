import { expect, test } from "vitest";
import { HourMoveTracker } from "./hour-move";

const T0 = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const up = (movePct: number) => ({ side: "long" as const, movePct });
const down = (movePct: number) => ({ side: "short" as const, movePct });

test("10% within an hour makes a row and is told of once; the row goes on, turns grey and leaves after 10 minutes", () => {
  const tracker = new HourMoveTracker();
  expect(tracker.step("MEUSDT", null, T0)).toBeNull();
  expect(tracker.rows()).toEqual([]);
  expect(tracker.step("MEUSDT", up(10.234), T0)).toMatchObject({ symbol: "MEUSDT", side: "long", state: "active", m60Pct: 10.23, since: T0, tailSince: null });
  expect(tracker.step("MEUSDT", up(12), T0 + 1000)).toBeNull();
  expect(tracker.rows()).toMatchObject([{ m60Pct: 12, since: T0 }]);
  tracker.step("MEUSDT", null, T0 + 2000);
  expect(tracker.rows()).toMatchObject([{ state: "tail", m60Pct: 12, tailSince: T0 + 2000 }]);
  tracker.step("MEUSDT", null, T0 + 2000 + 10 * MIN - 1);
  expect(tracker.rows()).toHaveLength(1);
  tracker.step("MEUSDT", null, T0 + 2000 + 10 * MIN);
  expect(tracker.rows()).toEqual([]);
});

test("a move that comes back is a row again, but is told of again only after 24 hours; the other side is news at once", () => {
  const tracker = new HourMoveTracker();
  expect(tracker.step("A", up(10), T0)).not.toBeNull();
  tracker.step("A", null, T0 + MIN);
  tracker.step("A", null, T0 + 11 * MIN);
  expect(tracker.step("A", up(11), T0 + 5 * HOUR)).toBeNull();
  expect(tracker.rows()).toMatchObject([{ state: "active", since: T0 + 5 * HOUR }]);
  expect(tracker.step("A", down(-10), T0 + 6 * HOUR)).toMatchObject({ side: "short", m60Pct: -10 });
  expect(tracker.rows()).toHaveLength(1);
  expect(tracker.step("A", up(10), T0 + 24 * HOUR - 1)).toBeNull();
  expect(tracker.step("A", up(10), T0 + 24 * HOUR)).not.toBeNull();
});

test("a coin whose Impulse of that side was told of within 24 hours has its row, but no second message", () => {
  const tracker = new HourMoveTracker();
  tracker.toldOf("A", "long", T0);
  expect(tracker.step("A", up(10), T0 + HOUR)).toBeNull();
  expect(tracker.rows()).toHaveLength(1);
  expect(tracker.step("A", down(-12), T0 + 2 * HOUR)).not.toBeNull();
});

test("an older message does not shorten the silence of a newer one, and nothing is kept for longer than it is needed", () => {
  const tracker = new HourMoveTracker();
  tracker.toldOf("A", "long", T0);
  tracker.toldOf("A", "long", T0 - 20 * HOUR);
  expect(tracker.step("A", up(10), T0 + 10 * HOUR)).toBeNull();
  tracker.step("A", null, T0 + 11 * HOUR);
  expect(tracker.symbols()).toEqual(["A"]);
  tracker.step("A", null, T0 + 25 * HOUR);
  expect(tracker.symbols()).toEqual([]);
});
