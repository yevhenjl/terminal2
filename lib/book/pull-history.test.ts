import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { PullHistory } from "./pull-history";
import type { VanishedWall } from "./pull-watch";

const WINDOW_MS = DEFAULTS.book.wall.repeat.windowMin * 60_000;
const pull = (over: Partial<VanishedWall> = {}): VanishedWall => ({
  side: "bid", from: 98, to: 99, price: 98.5, usdt: 100, leftUsdt: 0, wholeAt: 0, goneAt: 200, ...over,
});
const at = (from: number, to: number, side: "bid" | "ask" = "bid") => ({ side, from, to });

test("a report counts once however many frames carry it; pulls of one level add up", () => {
  const history = new PullHistory();
  const first = pull();
  for (let now = 0; now <= 5000; now += 200) history.add([first], now);
  expect(history.count(at(98, 99))).toBe(1);
  history.add([pull({ goneAt: 9000 })], 11_000);
  expect(history.count(at(98, 99))).toBe(2);
});

test("the level is a price range on one side: another zoom finds it, its neighbours do not", () => {
  const history = new PullHistory();
  history.add([pull()], 0);
  expect([at(98.2, 98.3), at(95, 100), at(97, 98), at(99, 100), at(98, 99, "ask")].map((w) => history.count(w))).toEqual([1, 1, 0, 0, 0]);
});

test("orders of several bins taken back together are one pull of the wider bin that holds them", () => {
  const history = new PullHistory();
  const both = (goneAt: number) => [pull({ goneAt }), pull({ from: 99, to: 100, price: 99.5, goneAt: goneAt + 1000 })];
  history.add(both(200), 3000);
  expect([at(98, 99), at(98, 100)].map((w) => history.count(w))).toEqual([1, 1]);
  history.add(both(8000), 11_000);
  expect([at(98, 99), at(98, 100)].map((w) => history.count(w))).toEqual([2, 2]);
});

test("a pull is forgotten after the window, and everything with a reset", () => {
  const history = new PullHistory();
  history.add([pull()], 0);
  history.add([pull({ goneAt: 60_000 })], 60_000);
  history.add([], WINDOW_MS);
  expect(history.count(at(98, 99))).toBe(2);
  history.add([], WINDOW_MS + 1);
  expect(history.count(at(98, 99))).toBe(1);
  history.reset();
  expect(history.count(at(98, 99))).toBe(0);
});
