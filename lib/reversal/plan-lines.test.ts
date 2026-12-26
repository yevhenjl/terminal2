import { expect, test, vi } from "vitest";
import type { Wall } from "@/lib/book/walls";
import { replan, tradePlan } from "./plan";
import { dragLine, limitEntry, minLeverage, PlanEdits, planLines, takeToDrag, wallsBeyond } from "./plan-lines";

/** Short from 105, SL 106.15, TP 103.67 / 102.95 / 102.23. */
const short = tradePlan({
  side: "short", entry: 105, entryT: 1_440_000, a: { t: 0, price: 99.9 }, b: { t: 600_000, price: 106 }, atr: 0.6, tickSize: "0.01", spreadBps: 2,
  anchoredVwap: null, sessionVwap: null, poc: null, zones: [], riskUsdt: 10, takerFeeBps: 5,
})!;
const long = tradePlan({
  side: "long", entry: 95, entryT: 1_440_000, a: { t: 0, price: 100.1 }, b: { t: 600_000, price: 94 }, atr: 0.6, tickSize: "0.01", spreadBps: 2,
  anchoredVwap: null, sessionVwap: null, poc: null, zones: [], riskUsdt: 10, takerFeeBps: 5,
})!;

test("a dragged line stands on the tick, the other ones stay", () => {
  expect(dragLine(short, "sl", 105.6789, "0.01")).toEqual({ sl: 105.68, tp: [103.67, 102.95, 102.23] });
  expect(dragLine(short, "tp2", 103.1234, "0.05")).toEqual({ sl: short.sl, tp: [103.67, 103.1, 102.23] });
  expect(dragLine(long, "sl", 94.4444, "0.01").sl).toBe(94.44);
});

test("the stop stays on the losing side, the takes on the winning one and in their order", () => {
  expect(dragLine(short, "sl", 103, "0.01").sl).toBe(105.01);
  expect(dragLine(long, "sl", 97, "0.01").sl).toBe(94.99);
  expect(dragLine(short, "tp1", 107, "0.01").tp).toEqual([104.99, 102.95, 102.23]);
  expect(dragLine(short, "tp1", 100, "0.01").tp).toEqual([102.95, 102.95, 102.23]);
  expect(dragLine(short, "tp2", 104.5, "0.01").tp).toEqual([103.67, 103.67, 102.23]);
  expect(dragLine(short, "tp3", 104.5, "0.01").tp).toEqual([103.67, 102.95, 102.95]);
  expect(dragLine(short, "tp3", -4, "0.01").tp[2]).toBe(0.01);
  expect(dragLine(long, "tp1", 94, "0.01").tp).toEqual([95.01, 97.05, 97.77]);
  expect(dragLine(long, "tp2", 99, "0.01").tp).toEqual([96.33, 97.77, 97.77]);
});

test("of takes at one price the furthest is dragged away from the entry, the nearest towards it", () => {
  const shared = { sl: 106, tp: [103.5, 103.5, 102] as [number, number, number] };
  expect([takeToDrag(shared, "tp1", true), takeToDrag(shared, "tp2", false)]).toEqual(["tp2", "tp1"]);
  expect([takeToDrag(shared, "tp3", true), takeToDrag(shared, "tp3", false), takeToDrag(shared, "sl", true)]).toEqual(["tp3", "tp3", "sl"]);
});

test("«лимитом»: the broken level when it is a better entry within 0.3·ATR₅, for 3 minutes", () => {
  const limit = limitEntry(short, 105.15)!;
  expect(limit.until).toBe(1_440_000 + 180_000);
  expect(limit.plan).toEqual(replan(short, { entry: 105.15 }));
  expect(limit.plan.rrNet[0]).toBeGreaterThan(short.rrNet[0]);
  expect(limitEntry(short, 105.19)).toBeNull(); // 0.19 > 0.18
  expect(limitEntry(short, 104.9)).toBeNull(); // a sweep: the level still holds
  expect(limitEntry(short, null)).toBeNull();
  expect(limitEntry(long, 94.9)!.plan.entry).toBe(94.9);
  expect(limitEntry(long, 95.1)).toBeNull();
  // the trader's stop is before the level: no entry past it
  expect(limitEntry(replan(short, { sl: 105.08 }), 105.15)).toBeNull();
  expect(limitEntry(replan(short, { sl: 105.15 }), 105.15)).toBeNull();
  expect(limitEntry(replan(long, { sl: 94.92 }), 94.9)).toBeNull();
});

test("the least leverage carries the position with the deposit; none without a deposit", () => {
  expect(minLeverage({ sizeUsdt: 691 }, 200)).toBe(4);
  expect(minLeverage({ sizeUsdt: 600 }, 200)).toBe(3);
  expect(minLeverage({ sizeUsdt: 50 }, 200)).toBe(1);
  expect(minLeverage({ sizeUsdt: 691 }, 0)).toBeNull();
});

test("Walls past the top: confirmed asks for a short, bids for a long, the two largest", () => {
  const wall = (side: Wall["side"], from: number, usdt: number, confirmed = true) => ({ side, from, to: from + 0.1, price: from + 0.05, usdt, confirmed }) as Wall;
  const walls = [wall("ask", 105.5, 9e6), wall("ask", 106.2, 1e6), wall("ask", 107, 3e6), wall("ask", 108, 2e6), wall("ask", 106.5, 8e6, false), wall("bid", 93, 5e6)];
  expect(wallsBeyond(walls, "short", { t: 0, price: 106 }).map((w) => w.from)).toEqual([107, 108]);
  expect(wallsBeyond(walls, "long", { t: 0, price: 94 }).map((w) => w.from)).toEqual([93]);
});

test("the trader's levels go with their Setup; without them the plan is the server's own object", () => {
  const edits = new PlanEdits();
  const told = vi.fn();
  edits.subscribe(told);
  const row = { id: "r1", plan: short };
  expect(edits.apply(row)).toBe(short);
  edits.set("r1", { sl: 105.5, tp: short.tp });
  expect(edits.apply(row)).toEqual(replan(short, { sl: 105.5 }));
  expect(edits.apply({ id: "r2", plan: short })).toBe(short);
  expect(edits.apply({ id: "r1" })).toBeNull();
  edits.set("r1", null);
  expect(edits.apply(row)).toBe(short);
  edits.set("r1", null);
  expect(told).toHaveBeenCalledTimes(2);
});

test("a plan of one take has one line for it, and a drag moves the whole of it", () => {
  const single = { ...replan(short, { tp: [103, 103, 103] }), exit: "single" as const };
  expect(planLines(short)).toEqual(["sl", "tp1", "tp2", "tp3"]);
  expect(planLines(single)).toEqual(["sl", "tp1"]);
  expect(takeToDrag(single, "tp1", true)).toBe("tp1");
  expect(dragLine(single, "tp1", 101.004, "0.01")).toEqual({ sl: short.sl, tp: [101, 101, 101] });
  expect(dragLine(single, "tp1", 107, "0.01").tp).toEqual([104.99, 104.99, 104.99]);
  expect(dragLine(single, "sl", 105.6, "0.01")).toEqual({ sl: 105.6, tp: [103, 103, 103] });
});
