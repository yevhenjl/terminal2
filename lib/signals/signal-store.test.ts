import { expect, test, vi } from "vitest";
import type { EndedPlan, ReversalRow } from "@/lib/reversal/events";
import type { BreakoutRow, ImpulseRow } from "@/lib/screener/events";
import { activeCount, minutesAgo, signalBadges, SignalStore, sortBreakouts, sortImpulses } from "./signal-store";

const row = (symbol: string, over: Partial<ImpulseRow> = {}): ImpulseRow => ({
  id: `id-${symbol}`, symbol, side: "long", state: "active", m5Pct: 5.5, r5Pct: 4, since: 1000, tailSince: null, oiChg15mPct: null, rvol5m: null, ...over,
});

test("snapshot sets the rows, diff updates and removes them", () => {
  const store = new SignalStore();
  store.applySnapshot({ impulses: [row("A"), row("B")] });
  store.applyDiff({ ts: 2, hourMoves: [], removedHourMoves: [], impulses: [row("A", { state: "tail", tailSince: 2 }), row("C")], removed: ["B"], breakouts: [], removedBreakouts: [] });
  expect(store.getImpulses().map((r) => [r.symbol, r.state]).sort()).toEqual([["A", "tail"], ["C", "active"]]);
  store.applyDiff({ ts: 3, hourMoves: [], removedHourMoves: [], impulses: [row("C", { state: "expired" })], removed: [], breakouts: [], removedBreakouts: [] });
  expect(store.getImpulses().map((r) => r.symbol)).toEqual(["A"]);
});

test("rows keep their identity until a change, and `signal` bumps the pulse", () => {
  const store = new SignalStore();
  const listener = vi.fn();
  store.subscribe(listener);
  store.applySnapshot({ impulses: [row("A")] });
  const rows = store.getImpulses();
  expect(store.getImpulses()).toBe(rows);
  expect(store.getPulse()).toBe(0);
  store.applySignal({ ts: 1, signal: { id: "x", ts: 1, symbol: "A", kind: "impulse5m", side: "long", movePct: 5 } });
  expect(store.getPulse()).toBe(1);
  expect(store.getImpulses()).toBe(rows);
  expect(listener).toHaveBeenCalledTimes(2);
});

test("the tab is sorted by signal time, newest first, then by |M₅|", () => {
  const sorted = sortImpulses([
    row("OLD", { since: 1, m5Pct: 20 }),
    row("SMALL", { since: 5, m5Pct: 5.1 }),
    row("BIGDOWN", { since: 5, m5Pct: -8, side: "short" }),
  ]);
  expect(sorted.map((r) => r.symbol)).toEqual(["BIGDOWN", "SMALL", "OLD"]);
});

test("the counter counts active rows only; minutes ago are whole minutes", () => {
  expect(activeCount([row("A"), row("B", { state: "tail" })])).toBe(1);
  expect(minutesAgo(0, 179_999)).toBe(2);
  expect(minutesAgo(10, 0)).toBe(0);
});

const breakout = (symbol: string, over: Partial<BreakoutRow> = {}): BreakoutRow => ({
  id: `b-${symbol}`, symbol, side: "long", state: "breaking", level: 100, price: 100.4, distPct: 0.4, distAtr: 0.2, rvol: 2,
  oiChg3Pct: 1, strength: 60, overheated: false, since: 1000, stateSince: 1000, ...over,
});

test("Breakout rows: snapshot, diff by SYMBOL:side, warm-up status", () => {
  const store = new SignalStore();
  store.applySnapshot({ impulses: [], breakouts: [breakout("A"), breakout("A", { side: "short", level: 90 })], warmup: { ready: 3, total: 10 } });
  expect(store.getBreakouts()).toHaveLength(2);
  expect(store.getWarmup()).toEqual({ ready: 3, total: 10 });
  store.applyDiff({ ts: 2, hourMoves: [], removedHourMoves: [], impulses: [], removed: [], breakouts: [breakout("B", { state: "preparing" })], removedBreakouts: ["A:short"], warmup: { ready: 10, total: 10 } });
  expect(store.getBreakouts().map((r) => `${r.symbol}:${r.side}`).sort()).toEqual(["A:long", "B:long"]);
  expect(store.getWarmup()).toEqual({ ready: 10, total: 10 });
});

test("Breakout tabs sort by SR, rows without SR after them by strength", () => {
  const rows = [
    breakout("A", { strength: 90 }), breakout("B", { strength: 40 }), breakout("C", { strength: 60 }),
    breakout("D", { strength: 95 }), breakout("E", { strength: 50 }),
  ];
  const long = (sr: number) => ({ sr, side: "long" as const });
  const scores = { A: long(55), B: long(72), C: long(72), E: long(10) };
  expect(sortBreakouts(rows, "long", scores).map((r) => r.symbol)).toEqual(["C", "B", "A", "E", "D"]);
  // an SR scored for the other side does not order the long tab
  expect(sortBreakouts(rows, "long", { ...scores, D: long(99), A: { sr: 99, side: "short" } }).map((r) => r.symbol))
    .toEqual(["D", "C", "B", "E", "A"]);
});

test("Breakout tabs without a rating sort by strength; badges ⚡ ▲ ▼; the counter adds breaking and confirmed Breakouts", () => {
  const rows = [breakout("A", { strength: 40 }), breakout("B", { strength: 80 }), breakout("C", { side: "short", strength: 90 })];
  expect(sortBreakouts(rows, "long").map((r) => r.symbol)).toEqual(["B", "A"]);
  expect(sortBreakouts(rows, "short").map((r) => r.symbol)).toEqual(["C"]);
  const badges = signalBadges([row("A")], [...rows, breakout("D", { state: "failed" }), breakout("A", { side: "short" })]);
  expect(Object.fromEntries(badges)).toEqual({ A: "⚡▲▼", B: "▲", C: "▼" });
  expect(activeCount([row("A")], [...rows, breakout("E", { state: "preparing" }), breakout("F", { state: "confirmed" })])).toBe(5);
});

test("`onSignal` listeners get every new Signal; one that throws does not stop the others", () => {
  const store = new SignalStore();
  const got: string[] = [];
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  store.onSignal(() => { throw new Error("boom"); });
  const off = store.onSignal((s) => got.push(s.id));
  store.applySignal({ ts: 1, signal: { id: "a", ts: 1, symbol: "A", kind: "impulse5m", side: "long" } });
  off();
  store.applySignal({ ts: 2, signal: { id: "b", ts: 2, symbol: "A", kind: "impulse5m", side: "long" } });
  expect(got).toEqual(["a"]);
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

test("Reversal Setups: the snapshot sets them, `reversal` changes them, one per symbol", () => {
  const store = new SignalStore();
  const reversal = (symbol: string, state: ReversalRow["state"]) => ({ symbol, state }) as ReversalRow;
  store.applySnapshot({ impulses: [], reversals: [reversal("A", "trendAlive"), reversal("B", "exhaustion")] });
  const impulses = store.getImpulses();
  store.applyReversals({ rows: [reversal("A", "exhaustion"), reversal("C", "trendAlive")], removed: ["B"] });
  expect(store.getReversals().map((r) => [r.symbol, r.state])).toEqual([["A", "exhaustion"], ["C", "trendAlive"]]);
  expect(store.getReversals()).toBe(store.getReversals());
  expect(store.getImpulses()).toBe(impulses);
  store.applySnapshot({ impulses: [] });
  expect(store.getReversals()).toEqual([]);
});

test("ended plans: `reversal` sends the whole list when it changed, and says nothing of it otherwise", () => {
  const store = new SignalStore();
  const ended = (id: string) => ({ id, symbol: id }) as EndedPlan;
  store.applySnapshot({ impulses: [], endedPlans: [ended("A")] });
  store.applyReversals({ rows: [], removed: [] });
  expect(store.getEndedPlans()).toEqual([ended("A")]);
  store.applyReversals({ rows: [], removed: [], endedPlans: [ended("B")] });
  expect(store.getEndedPlans()).toEqual([ended("B")]);
  store.applySnapshot({ impulses: [] });
  expect(store.getEndedPlans()).toEqual([]);
});

test("hour moves come with the snapshot and change with `diff`; one hides behind the Impulse of its side and is back after it", () => {
  const store = new SignalStore();
  const move = { id: "m", symbol: "MEUSDT", side: "long" as const, state: "active" as const, m60Pct: 10.4, since: 1, tailSince: null, oiChg15mPct: null };
  const impulse = { id: "i", symbol: "MEUSDT", side: "long" as const, state: "active" as const, m5Pct: 5, r5Pct: 5, since: 2, tailSince: null, oiChg15mPct: null, rvol5m: null };
  const diff = { ts: 0, impulses: [], removed: [], hourMoves: [], removedHourMoves: [], breakouts: [], removedBreakouts: [] };
  store.applySnapshot({ impulses: [], hourMoves: [move] });
  expect(store.getHourMoves()).toEqual([move]);
  expect(activeCount([...store.getImpulses(), ...store.getHourMoves()])).toBe(1);
  store.applyDiff({ ...diff, impulses: [impulse] });
  expect(store.getHourMoves()).toEqual([]);
  store.applyDiff({ ...diff, impulses: [{ ...impulse, side: "short", m5Pct: -5 }] });
  expect(store.getHourMoves()).toEqual([move]);
  store.applyDiff({ ...diff, removedHourMoves: ["MEUSDT"] });
  expect(store.getHourMoves()).toEqual([]);
});
