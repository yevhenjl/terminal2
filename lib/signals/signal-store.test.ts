import { expect, test, vi } from "vitest";
import type { ImpulseRow } from "@/lib/screener/events";
import { activeCount, minutesAgo, SignalStore, sortImpulses } from "./signal-store";

const row = (symbol: string, over: Partial<ImpulseRow> = {}): ImpulseRow => ({
  id: `id-${symbol}`, symbol, side: "long", state: "active", m5Pct: 5.5, r5Pct: 4, since: 1000, tailSince: null, oiChg15mPct: null, ...over,
});

test("snapshot sets the rows, diff updates and removes them", () => {
  const store = new SignalStore();
  store.applySnapshot([row("A"), row("B")]);
  store.applyDiff({ ts: 2, impulses: [row("A", { state: "tail", tailSince: 2 }), row("C")], removed: ["B"] });
  expect(store.getImpulses().map((r) => [r.symbol, r.state]).sort()).toEqual([["A", "tail"], ["C", "active"]]);
  store.applyDiff({ ts: 3, impulses: [row("C", { state: "expired" })], removed: [] });
  expect(store.getImpulses().map((r) => r.symbol)).toEqual(["A"]);
});

test("rows keep their identity until a change, and `signal` bumps the pulse", () => {
  const store = new SignalStore();
  const listener = vi.fn();
  store.subscribe(listener);
  store.applySnapshot([row("A")]);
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
