import { beforeEach, expect, test, vi } from "vitest";
import { openDb } from "@/lib/db/open";
import type { Candle } from "@/lib/types";
import { TradeJournal } from "./journal";
import { TradeStore } from "./store";
import type { NewTrade } from "./trade";

const MIN = 60_000;
const NOW = 1_000 * MIN + 20_000;
const QUIET = { info: () => {}, warn: () => {}, error: () => {} } as never;
const PLAN: NewTrade = {
  symbol: "XUSDT", side: "long", entry: 100, sl: 99, tp: [102, 102, 102], exit: "single", costs: { feeBps: 10, spreadBps: 2, slippageBps: 4 }, atr1m: 0.5, book: null,
};
const minute = (t: number, l: number, h: number, closed = true): Candle => ({ t, o: (l + h) / 2, h, l, c: (l + h) / 2, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed });

let now: number;
let candles: Record<string, Candle[]>;
let store: TradeStore;
const loadMinutes = vi.fn(async (symbol: string, from: number, limit: number) => {
  if (!candles[symbol]) throw new Error("no answer");
  return candles[symbol].filter((k) => k.t >= from).slice(0, limit);
});
const journal = () => new TradeJournal({
  store: () => store, loadMinutes, peers: () => ["XUSDT", "AUSDT", "BUSDT"], context: () => ({ liquidated1m: { long: 5, short: 0 }, oiPct: { 5: 1, 15: null, 60: null }, funding8hPct: null, longShort: null }),
  now: () => now, log: QUIET,
});
const price = (j: TradeJournal, last: number, symbol = "XUSDT") => j.onPrices([{ symbol, last, ts: now }]);
const settle = () => vi.waitFor(() => { if (loadMinutes.mock.results.some((r) => r.type === "incomplete")) throw new Error("busy"); }).then(() => new Promise((r) => setTimeout(r, 5)));

beforeEach(() => {
  now = NOW;
  candles = {};
  store = new TradeStore(openDb(":memory:"));
  loadMinutes.mockClear();
});

test("a plan at the market enters at the price of now, whatever the plan says; its result is written", () => {
  const j = journal();
  j.start();
  price(j, 100.2);
  const made = j.create({ ...PLAN, entry: 100.6 });
  expect(made).toMatchObject({ kind: "market", state: "open", entry: 100.2, createdTs: NOW, filledTs: NOW, peers: expect.arrayContaining(["AUSDT", "BUSDT"]), context: { book: null, server: { liquidated1m: { long: 5 } } } });
  now += 1000;
  price(j, 102.1);
  expect(j.all()[0]).toMatchObject({ state: "closed", closedTs: NOW + 1000, exits: [{ price: 102, why: "tp" }] });
  expect(new TradeStore(store.db).all()).toEqual(j.all());
});

test("the risk is that of the card's size from the price it entered at; a limit order keeps that of the plan", () => {
  const j = journal();
  price(j, 100.04);
  // costs of 0.16%: 1.2 to lose from 100.04 for every 1.16 from 100
  expect(j.create({ ...PLAN, riskUsdt: 10 }).riskUsdt).toBeCloseTo((10 * (1.04 + 0.160064)) / 1.16);
  price(j, 99.2);
  expect(j.create({ ...PLAN, riskUsdt: 10 }).riskUsdt).toBeCloseTo((10 * (0.2 + 0.15872)) / 1.16);
  price(j, 101);
  expect(j.create({ ...PLAN, riskUsdt: 10 })).toMatchObject({ kind: "limit", riskUsdt: 10 });
  expect(j.create(PLAN).riskUsdt).toBeUndefined();
});

test("the open ones are those that go on or wait", () => {
  const j = journal();
  j.start();
  price(j, 100);
  const [a, b] = [j.create(PLAN), j.create({ ...PLAN, sl: 97 })];
  price(j, 101);
  const c = j.create(PLAN);
  expect(j.open().map((t) => t.id).sort()).toEqual([a.id, b.id, c.id].sort());
  now += 1000;
  price(j, 98.5);
  expect(j.open().map((t) => t.id)).toEqual([b.id]);
  expect(j.all()).toHaveLength(3);
});

test("an entry better than the market waits as a limit order", () => {
  const j = journal();
  j.start();
  price(j, 101);
  expect(j.create(PLAN)).toMatchObject({ kind: "limit", state: "waiting", entry: 100 });
  now += 1000;
  price(j, 100);
  expect(j.all()[0].state).toBe("waiting");
  now += 1000;
  price(j, 99.99);
  expect(j.all()[0]).toMatchObject({ state: "open", filledTs: now });
});

test("nothing is recorded without a price of now, or when it is already past the stop or the take", () => {
  const j = journal();
  j.start();
  expect(() => j.create(PLAN)).toThrow("нет свежей цены");
  price(j, 98.9);
  expect(() => j.create({ ...PLAN, entry: 99.5 })).toThrow("цена уже за стопом");
  price(j, 102.5);
  expect(() => j.create({ ...PLAN, entry: 103 })).toThrow("цена уже за тейком");
  price(j, 100);
  now += 20_000;
  expect(() => j.create(PLAN)).toThrow("нет свежей цены");
  expect(j.all()).toEqual([]);
});

test("after a restart the missed minutes are read from the candles before live prices count again", async () => {
  const first = journal();
  first.start();
  price(first, 100);
  first.create(PLAN);
  first.stop();
  now = NOW + 10 * MIN;
  const from = 1_000 * MIN;
  candles.XUSDT = [...Array.from({ length: 5 }, (_, i) => minute(from + i * MIN, 99.6, 100.8)), minute(from + 5 * MIN, 98, 100), minute(from + 6 * MIN, 99, 103)];
  const again = journal();
  again.start();
  price(again, 102.5); // it looks like a take, but the stop came first
  await settle();
  expect(again.all()[0]).toMatchObject({ state: "closed", exits: [{ price: 99, why: "sl" }], closedTs: from + 6 * MIN });
  expect(again.all()[0].uncertain).toBeUndefined();
});

test("a stop in the very minute of the entry is told as uncertain: the candle holds prices from before it", async () => {
  const first = journal();
  first.start();
  price(first, 100);
  first.create(PLAN);
  first.stop();
  now = NOW + 2 * MIN;
  candles.XUSDT = [minute(1_000 * MIN, 98, 100.5)];
  const again = journal();
  again.start();
  price(again, 100);
  await settle();
  expect(again.all()[0]).toMatchObject({ state: "closed", uncertain: true, exits: [{ why: "sl" }] });
});

test("so is break-even in the minute that took TP1: its lowest price may be from before", async () => {
  const first = journal();
  first.start();
  price(first, 100);
  first.create({ ...PLAN, exit: undefined, tp: [101, 102, 103] });
  now += 5000;
  price(first, 101);
  first.stop();
  now = NOW + 2 * MIN;
  candles.XUSDT = [minute(1_000 * MIN, 99.8, 101.2)];
  const again = journal();
  again.start();
  price(again, 101);
  await settle();
  expect(again.all()[0]).toMatchObject({ state: "closed", uncertain: true, exits: [{ why: "tp" }, { why: "be" }] });
});

test("a gap in the prices, as after the computer slept, is filled from the candles too; a failure is tried again", async () => {
  const j = journal();
  j.start();
  price(j, 100);
  j.create(PLAN);
  now += 5 * MIN;
  price(j, 102.5);
  await settle();
  expect(j.all()[0].state).toBe("open"); // no candles yet: nothing is guessed
  candles.XUSDT = [minute(1_001 * MIN, 99.5, 101), minute(1_002 * MIN, 100, 102.2)];
  now += 31_000;
  for (let s = 0; s < 31; s++) price(j, 102.5);
  await settle();
  expect(j.all()[0]).toMatchObject({ state: "closed", exits: [{ price: 102, why: "tp" }], closedTs: 1_003 * MIN });
});

test("the same trade on the coins in play is counted once its 4 hours are over", async () => {
  const j = journal();
  j.start();
  price(j, 100);
  j.create(PLAN);
  now += 1000;
  price(j, 102);
  const before = Array.from({ length: 15 }, (_, i) => minute((985 + i) * MIN, 9.9, 10.1));
  candles.AUSDT = [...before, minute(1_000 * MIN, 9.9, 10.1), minute(1_001 * MIN, 9.5, 10)];
  await settle();
  expect(loadMinutes).not.toHaveBeenCalled();
  now = NOW + 4 * 60 * MIN + 2 * MIN;
  price(j, 102);
  await settle();
  expect(j.all()[0].control).toEqual({ n: 1, gross: -1 }); // the other coin did not answer
});

test("a record can be removed", () => {
  const j = journal();
  j.start();
  price(j, 100);
  const { id } = j.create(PLAN);
  j.remove(id);
  expect(j.all()).toEqual([]);
  expect(() => j.remove(id)).toThrow("нет такой записи");
});
