import { describe, expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { advance, peerGross, resultOf, summaryOf, type Bar, type JournalTrade } from "./trade";

const MIN = 60_000;
const COSTS = { feeBps: 10, spreadBps: null, slippageBps: 3 }; // 0.13 at 100
const trade = (over: Partial<JournalTrade> = {}): JournalTrade => ({
  id: "a", symbol: "XUSDT", side: "long", kind: "market", state: "open", createdTs: 0, entry: 100, sl: 99, tp: [102, 102, 102], exit: "single",
  costs: COSTS, atr1m: 0.5, filledTs: 0, closedTs: null, exits: [], seenTo: 0, context: { book: null, server: null }, peers: [], control: null, ...over,
});
/** The minute `n` as low, high and close; it opens at `o`. */
const bar = (n: number, l: number, h: number, c = h, o = l): Bar => ({ t: n * MIN, end: (n + 1) * MIN, o, h, l, c });
const run = (from: JournalTrade, ...bars: Bar[]) => bars.reduce(advance, from);
const mirror = (t: JournalTrade): JournalTrade => ({ ...t, side: "short", entry: 200 - t.entry, sl: 200 - t.sl, tp: t.tp.map((p) => 200 - p) as [number, number, number] });
const flip = (b: Bar): Bar => ({ ...b, o: b.o === null ? null : 200 - b.o, h: 200 - b.l, l: 200 - b.h, c: 200 - b.c });

describe("one take", () => {
  test("the take, the stop, and the stop when one minute holds both", () => {
    expect(run(trade(), bar(0, 99.5, 101), bar(1, 100, 102))).toMatchObject({ state: "closed", closedTs: 2 * MIN, exits: [{ share: 1, price: 102, why: "tp" }] });
    expect(run(trade(), bar(0, 99, 101)).exits).toMatchObject([{ price: 99, why: "sl" }]);
    expect(run(trade(), bar(0, 98.9, 103, 101, 100)).exits).toMatchObject([{ price: 99, why: "sl" }]);
  });
  test("a minute that opens beyond the stop closes at its open, a tick at the stop itself", () => {
    expect(run(trade(), bar(0, 97, 98, 98, 98)).exits[0].price).toBe(98);
    expect(advance(trade(), { t: 5000, end: 5000, o: null, h: 98.7, l: 98.7, c: 98.7 }).exits[0].price).toBe(99);
  });
  test("after 4 hours at the market", () => {
    const quiet = Array.from({ length: 240 }, (_, n) => bar(n, 99.5, 100.5));
    const open = run(trade(), ...quiet);
    expect(open.state).toBe("open");
    expect(run(open, bar(240, 100, 103, 102, 100.4)).exits).toMatchObject([{ price: 100.4, why: "time" }]);
  });
  test("a short is the mirror of a long", () => {
    const bars = [bar(0, 99.5, 101), bar(1, 100, 102)];
    expect(run(mirror(trade()), ...bars.map(flip)).exits).toMatchObject([{ price: 98, why: "tp" }]);
    expect(run(mirror(trade()), flip(bar(0, 98.9, 100.5, 100, 100))).exits).toMatchObject([{ price: 101, why: "sl" }]);
  });
  test("what was seen already, and a trade that is over, change nothing", () => {
    const seen = trade({ seenTo: 5 * MIN });
    expect(advance(seen, bar(2, 90, 110))).toBe(seen);
    const over = run(trade(), bar(0, 99, 101));
    expect(advance(over, bar(1, 90, 110))).toBe(over);
  });
});

describe("a limit order", () => {
  const waiting = trade({ kind: "limit", state: "waiting", filledTs: null });
  test("is filled only when the price goes through it, and that minute may stop it but not take", () => {
    expect(run(waiting, bar(0, 100, 103)).state).toBe("waiting");
    expect(run(waiting, bar(0, 99.9, 103))).toMatchObject({ state: "open", filledTs: MIN, exits: [] });
    expect(run(waiting, bar(0, 98.5, 103))).toMatchObject({ state: "closed", exits: [{ price: 99, why: "sl" }] });
  });
  test("is taken back after 4 hours", () => {
    expect(advance(waiting, bar(240, 99, 103))).toMatchObject({ state: "missed", closedTs: 240 * MIN, exits: [] });
  });
});

describe("in parts", () => {
  const split = trade({ exit: undefined, tp: [101, 102, 103] });
  test("half at TP1, then the stop at break-even from the next minute on", () => {
    const one = run(split, bar(0, 99.5, 101.2));
    expect(one).toMatchObject({ state: "open", exits: [{ share: 0.5, price: 101, why: "tp" }] });
    const over = run(one, bar(1, 100.05, 102.1, 101, 101));
    expect(over.exits.map((e) => [e.share, e.why])).toEqual([[0.5, "tp"], [0.5, "be"]]);
    expect(over.exits[1].price).toBeCloseTo(100.13, 9);
  });
  test("all three in one minute", () => {
    expect(run(split, bar(0, 99.5, 104)).exits.map((e) => [e.share, e.price])).toEqual([[0.5, 101], [0.3, 102], [0.2, 103]]);
  });
  test("over after 30 minutes without TP1, and after 2 hours with it", () => {
    const quiet = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => bar(from + i, 100.2, 100.8));
    expect(run(split, ...quiet(0, 31))).toMatchObject({ state: "closed", exits: [{ share: 1, why: "time" }] });
    const one = run(split, bar(0, 99.5, 101.2), ...quiet(1, 120));
    expect(one.state).toBe("open");
    expect(run(one, ...quiet(120, 121)).exits.at(-1)).toMatchObject({ share: 0.5, why: "time" });
  });
});

test("R after costs is −1 at the stop, as in the card; before costs it is the move alone", () => {
  expect(resultOf(run(trade(), bar(0, 99, 101)))).toEqual({ net: -1, gross: -1 });
  const won = resultOf(run(trade(), bar(0, 99.5, 102)))!;
  expect(won.gross).toBeCloseTo(2, 9);
  expect(won.net).toBeCloseTo((2 - 0.13) / 1.13, 9);
  expect(resultOf(trade())).toBeNull();
});

test("the same trade on another coin: distances in its own average minute, entered at the same moment", () => {
  const minute = (n: number, l: number, h: number): Candle => ({ t: n * MIN, o: (l + h) / 2, h, l, c: (l + h) / 2, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true });
  const own = trade({ filledTs: 15 * MIN + 20_000 }); // the stop is 2 average minutes away, the take 4
  const before = Array.from({ length: 15 }, (_, n) => minute(n, 9.9, 10.1)); // 0.2 a minute: the stop at 9.6, the take at 10.8
  expect(peerGross(own, [...before, minute(15, 9.9, 10.1), minute(16, 10, 10.79), minute(17, 10, 10.8)])).toBeCloseTo(2, 9);
  expect(peerGross(own, [...before, minute(15, 9.6, 10.1)])).toBe(-1);
  expect(peerGross(own, [...before, minute(15, 9.9, 10.1)])).toBeNull(); // the history ends before the trade
  expect(peerGross(own, before.slice(5))).toBeNull(); // no average minute
  expect(peerGross({ ...own, atr1m: null }, [...before, minute(15, 9.6, 10.1)])).toBeNull();
});

test("the summary: mean after costs, the difference from other coins before costs, both with two errors", () => {
  const closed = (gross: number, control: number | null) => ({ ...trade(), state: "closed" as const, closedTs: 1, exits: [{ share: 1, price: 100 + gross, ts: 1, why: "tp" as const }], control: control === null ? null : { n: 5, gross: control } });
  const s = summaryOf([closed(2, 0.5), closed(-1, 0.5), closed(2, null), trade(), trade({ state: "missed" })]);
  expect(s).toMatchObject({ n: 3, open: 1, missed: 1, compared: 2, enough: false });
  expect(s.net!.mean).toBeCloseTo((2 * (2 - 0.13) / 1.13 + (-1 - 0.13) / 1.13) / 3, 9);
  expect(s.edge!.mean).toBeCloseTo(0, 9);
  expect(s.edge!.error).toBeCloseTo(2 * Math.sqrt(4.5 / 2), 9);
  expect(summaryOf([closed(2, null)])).toMatchObject({ n: 1, net: { error: null }, edge: null });
  expect(summaryOf([])).toMatchObject({ n: 0, net: null, edge: null });
});
