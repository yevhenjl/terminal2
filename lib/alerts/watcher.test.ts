import type Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openDb } from "@/lib/db/open";
import type { Candle, TF } from "@/lib/types";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import type { AlertFiring, NewAlert } from "./events";
import { AlertStore } from "./store";
import { AlertWatcher } from "./watcher";

const MIN = 60_000;
const T0 = 1_800_000_000_000; // on a 5m boundary
const log = { info: vi.fn(), warn: vi.fn() };
const flush = () => vi.advanceTimersByTimeAsync(10);

let db: Database.Database;
let server: FakeWsServer;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  db = openDb(":memory:");
  server = new FakeWsServer();
  log.warn.mockClear();
});
afterEach(() => vi.useRealTimers());

/** A server process on the shared database. `closes`: what REST answers as the last closed candles. */
function setup(closes: () => Candle[] | Promise<Candle[]> = () => []) {
  const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log });
  const loadCandles = vi.fn<(symbol: string, tf: TF) => Promise<Candle[]>>(async () => closes());
  const watcher = new AlertWatcher({ ws, store: () => new AlertStore(db), loadCandles, now: () => Date.now(), log });
  const fired: AlertFiring[] = [];
  const onChanged = vi.fn();
  watcher.listen({ onFired: (f) => fired.push(f), onChanged });
  watcher.start();
  const price = (last: number, symbol = "BTCUSDT", lateMs = 0) => watcher.onPrices([{ symbol, last, ts: Date.now() - lateMs }]);
  return { watcher, ws, loadCandles, fired, onChanged, price };
}
const tick = (over: Partial<NewAlert> = {}): NewAlert => ({ symbol: "BTCUSDT", price: 100, kind: "cross", trigger: "tick", repeat: false, ...over });
const candle = (t: number, c: number, closed = true): Candle => ({ t, o: c, h: c, l: c, c, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed });
const kline = (t: number, c: number, closed = true, tf = "5m") => server.push("market", {
  e: "kline", E: Date.now(), s: "BTCUSDT",
  k: { t, i: tf, x: closed, n: 1, o: `${c}`, h: `${c}`, l: `${c}`, c: `${c}`, v: "1", q: "1", Q: "1" },
});

test("a one-shot tick alert fires once, in its direction only, for its symbol only", () => {
  const { watcher, fired, price } = setup();
  price(99);
  const up = watcher.create(tick({ kind: "crossUp" }));
  const down = watcher.create(tick({ kind: "crossDown", price: 98 }));
  price(101, "ETHUSDT");
  price(99.5);
  expect(fired).toEqual([]);
  price(100.5);
  expect(fired).toEqual([{ ts: T0, id: `${up.id}:0`, side: "long", price: 100.5, alert: { ...up, active: false, firedTs: T0 } }]);
  expect(watcher.list().map((a) => a.id)).toEqual([down.id]);
  price(99);
  price(101);
  expect(fired).toHaveLength(1);
  price(97);
  expect(fired.map((f) => f.side)).toEqual(["long", "short"]);
  expect(watcher.all()).toHaveLength(2);
});

test("acceptance: a repeating alert never fires more than once per 5 minutes, over a restart too", () => {
  let { watcher, fired, price } = setup();
  price(99);
  watcher.create(tick({ repeat: true }));
  const times: number[] = [];
  for (let sec = 0; sec < 20 * 60; sec++) {
    if (sec === 400) {
      watcher.stop();
      ({ watcher, fired, price } = setup());
    }
    price(sec % 2 === 0 ? 101 : 99);
    times.push(...fired.splice(0).map((f) => f.ts - T0));
    vi.setSystemTime(Date.now() + 1000);
  }
  expect(times).toEqual([0, 5 * MIN, 10 * MIN, 15 * MIN]);
});

test("acceptance: alerts survive a restart; a level crossed while the server was down fires at the first price", () => {
  const before = setup();
  before.price(99);
  const crossed = before.watcher.create(tick({ note: "вход" }));
  const waiting = before.watcher.create(tick({ price: 120, kind: "crossUp", repeat: true }));
  before.watcher.stop();
  const after = setup();
  expect(after.watcher.list()).toEqual([crossed, waiting]);
  after.price(105);
  expect(after.fired.map((f) => f.alert.id)).toEqual([crossed.id]);
  after.watcher.stop();
  // over for good, and still there to be told to a page that was closed
  const third = setup();
  expect(third.watcher.list()).toEqual([waiting]);
  expect(third.watcher.recentFirings()).toEqual(after.fired);
  vi.setSystemTime(T0 + 25 * 60 * MIN);
  expect(third.watcher.recentFirings()).toEqual([]);
});

test("a moved alert starts over on the side the price is on now; a new direction alone keeps it", () => {
  const { watcher, fired, price } = setup();
  price(99);
  const { id } = watcher.create(tick());
  watcher.change(id, { price: 90 }); // the line went past the price, the price did not cross it
  price(98);
  expect(fired).toEqual([]);
  watcher.change(id, { kind: "crossDown" });
  price(89);
  expect(fired.map((f) => f.side)).toEqual(["short"]);
  // switched on again after it fired
  watcher.change(id, { active: true });
  price(91);
  price(88);
  expect(fired).toHaveLength(2);
});

test("a page's report fires the alert once: the second one, a late one and the server's own price add nothing", () => {
  const { watcher, fired, price } = setup();
  price(99);
  const { id } = watcher.create(tick({ kind: "crossUp" }));
  expect(watcher.report(id, { after: 0, level: 100, side: "short", price: 99 }).active).toBe(true); // not the direction it waits for
  expect(watcher.report(id, { after: 0, level: 100, side: "long", price: 100.1 })).toMatchObject({ active: false, firedTs: T0 });
  expect(watcher.report(id, { after: 0, level: 100, side: "long", price: 100.1 })).toMatchObject({ active: false, firedTs: T0 });
  price(101);
  expect(fired.map((f) => f.id)).toEqual([`${id}:0`]);
  const repeating = watcher.create(tick({ price: 200, repeat: true }));
  watcher.report(repeating.id, { after: 0, level: 200, side: "long", price: 200 });
  vi.setSystemTime(T0 + 10 * MIN);
  watcher.report(repeating.id, { after: 0, level: 200, side: "long", price: 200 }); // a page that missed the first one
  expect(fired).toHaveLength(2);
  expect(() => watcher.report("none", { after: 0, level: 100, side: "long", price: 1 })).toThrow("no such alert");
});

test("a close alert looks at closed candles of its own timeframe, never at the price inside one", async () => {
  const { watcher, fired, price, loadCandles } = setup(() => [candle(T0 - 5 * MIN, 99), candle(T0, 99.5, false)]);
  const alert = watcher.create(tick({ trigger: "close", tf: "5m", kind: "crossUp" }));
  await flush();
  expect(server.subscriptionsOf("market")).toEqual(["btcusdt@kline_5m"]);
  expect(loadCandles).toHaveBeenCalledWith("BTCUSDT", "5m");
  price(99);
  price(105);
  kline(T0, 105, false);
  kline(T0, 105, true, "15m");
  expect(fired).toEqual([]);
  kline(T0, 99.9);
  kline(T0 + 5 * MIN, 101);
  expect(fired).toMatchObject([{ id: `${alert.id}:0`, side: "long", price: 101, candleTime: T0 + 5 * MIN, alert: { tf: "5m" } }]);
  await flush();
  expect(server.subscriptionsOf("market")).toEqual([]); // nobody waits for these candles any more
});

test("the close that came while the connection or the server was down is read over REST", async () => {
  let last = candle(T0 - 5 * MIN, 99);
  const first = setup(() => [last]);
  first.watcher.create(tick({ trigger: "close", tf: "5m", repeat: true }));
  await flush();
  last = candle(T0, 101);
  server.dropAll();
  await vi.advanceTimersByTimeAsync(5000);
  expect(first.fired.map((f) => f.price)).toEqual([101]);
  first.watcher.stop();
  first.ws.close();
  vi.setSystemTime(T0 + 6 * MIN);
  last = candle(T0 + 5 * MIN, 98);
  const second = setup(() => [last]);
  await flush();
  expect(second.fired.map((f) => f.price)).toEqual([98]);
});

test("REST down: a close alert keeps asking, and fires on the stream meanwhile once it knows the side", async () => {
  let down = true;
  const { watcher, fired, loadCandles } = setup(() => (down ? Promise.reject(new Error("502")) : [candle(T0 - 5 * MIN, 99)]));
  const { id } = watcher.create(tick({ trigger: "close", tf: "5m" }));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(loadCandles).toHaveBeenCalledTimes(3); // at once, after 10 s and after 20 more
  down = false;
  await vi.advanceTimersByTimeAsync(10_000);
  kline(T0, 101);
  expect(fired.map((f) => f.alert.id)).toEqual([id]);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(loadCandles).toHaveBeenCalledTimes(4);
});

test("a firing reaches the trader even when the database refuses the write; it is written later, and stays one", async () => {
  const { watcher, fired, price } = setup();
  price(99);
  const { id } = watcher.create(tick());
  db.exec("CREATE TRIGGER busy BEFORE UPDATE ON alerts BEGIN SELECT RAISE(ABORT, 'busy'); END");
  price(101);
  expect(fired).toHaveLength(1);
  expect(log.warn).toHaveBeenCalledWith("alerts: write failed", expect.anything());
  expect(watcher.report(id, { after: 0, level: 100, side: "long", price: 101 }).active).toBe(false);
  expect(fired).toHaveLength(1);
  expect(new AlertStore(db).get(id)!.alert.active).toBe(true);
  db.exec("DROP TRIGGER busy");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(new AlertStore(db).get(id)!.alert).toMatchObject({ active: false, firedTs: T0 });
});

test("a report about a level the alert has left does not fire it", () => {
  const { watcher, fired, price } = setup();
  price(99);
  const { id } = watcher.create(tick());
  watcher.change(id, { price: 110 });
  expect(watcher.report(id, { after: 0, level: 100, side: "long", price: 100.1 })).toMatchObject({ active: true, price: 110 });
  expect(fired).toEqual([]);
});

test("the side of a new or moved alert is the page's price, else the server's while it is fresh", () => {
  const { watcher, fired, price } = setup();
  price(99);
  watcher.create(tick({ price: 102, seen: 105 })); // the market ran within the second
  expect(watcher.list()[0]).not.toHaveProperty("seen");
  vi.setSystemTime(T0 + 2001);
  const stale = watcher.create(tick({ price: 103 }));
  const moved = watcher.create(tick({ price: 200, seen: 105 }));
  watcher.change(moved.id, { price: 104 }, 105);
  price(105);
  expect(fired).toEqual([]);
  price(102.5);
  expect(fired.map((f) => f.alert.id)).toEqual([stale.id, moved.id]);
});

test("a price from before the alert, or before its move, says nothing about it, however late it comes", () => {
  const { watcher, fired, price } = setup();
  // live, 2026-12-22: a frame 5 s late still had the price from before the fall
  const { id } = watcher.create(tick({ price: 100, seen: 101, repeat: true }));
  vi.setSystemTime(T0 + 1000);
  price(99, "BTCUSDT", 5000);
  price(99, "BTCUSDT", 1001);
  expect(fired).toEqual([]);
  price(99.5, "BTCUSDT", 1000); // from the moment of the alert on, a late one counts
  expect(fired.map((f) => f.price)).toEqual([99.5]);
  vi.setSystemTime(T0 + 10 * MIN);
  watcher.change(id, { price: 90 }, 95);
  watcher.change(id, { note: "x" }); // the level is the same: so is the moment it was set
  vi.setSystemTime(T0 + 10 * MIN + 2000);
  price(89, "BTCUSDT", 3000);
  expect(fired).toHaveLength(1);
  price(89, "BTCUSDT", 1500);
  expect(fired).toHaveLength(2);
});

test("a late price is not a fresh one: it does not give a new alert its side", () => {
  const { watcher, fired, price } = setup();
  price(99, "BTCUSDT", 3000);
  watcher.create(tick());
  price(101);
  expect(fired).toEqual([]);
  price(99);
  expect(fired).toHaveLength(1);
});

test("a restart keeps the moment of the creation; a level crossed meanwhile still fires", () => {
  const first = setup();
  first.watcher.create(tick({ seen: 101 }));
  first.watcher.stop();
  vi.setSystemTime(T0 + 3000);
  const { fired, price } = setup();
  price(99, "BTCUSDT", 4000);
  expect(fired).toEqual([]);
  price(99, "BTCUSDT", 1000);
  expect(fired).toHaveLength(1);
});

test("a close from before the move of a close alert tells its side only", async () => {
  const { watcher, fired } = setup(() => [candle(T0 - 5 * MIN, 99)]);
  const { id } = watcher.create(tick({ trigger: "close", tf: "5m", price: 200 }));
  await flush();
  vi.setSystemTime(T0 + 5 * MIN + 2000);
  watcher.change(id, { price: 100 });
  kline(T0, 101); // closed 2 s before the move, came after it
  expect(fired).toEqual([]);
  kline(T0 + 5 * MIN, 102);
  expect(fired).toEqual([]);
  kline(T0 + 10 * MIN, 99);
  expect(fired.map((f) => f.side)).toEqual(["short"]);
});

test("a clock that ran ahead when the alert was set and was put right does not silence it", () => {
  const { watcher, fired, price } = setup();
  vi.setSystemTime(T0 + 60 * MIN);
  watcher.create(tick({ seen: 99 }));
  vi.setSystemTime(T0);
  price(101);
  expect(fired).toHaveLength(1);
});

test("a price with a time to come is as fresh as its arrival, no longer", () => {
  const { watcher, fired, price } = setup();
  price(99, "BTCUSDT", -3_600_000);
  vi.setSystemTime(T0 + 2001);
  watcher.create(tick());
  price(101);
  expect(fired).toEqual([]);
});

test("clocks that disagree by more than a minute (a recording) do not silence an alert", () => {
  for (const lateMs of [3_600_000, -3_600_000]) {
    const { watcher, fired, price } = setup();
    watcher.create(tick({ seen: 99 }));
    price(101, "BTCUSDT", lateMs);
    expect(fired).toHaveLength(1);
    watcher.stop();
  }
});

test("every change is announced, a tick alert has no timeframe, and there is a limit", () => {
  const { watcher, onChanged } = setup();
  const { id } = watcher.create(tick({ tf: "5m" }));
  expect(watcher.list()[0].tf).toBeUndefined();
  expect(watcher.change(id, { trigger: "close", tf: "1h" })).toMatchObject({ trigger: "close", tf: "1h" });
  expect(watcher.change(id, { trigger: "tick" }).tf).toBeUndefined();
  expect(() => watcher.change(id, { trigger: "close" })).toThrow("tf is required");
  watcher.remove(id);
  expect(onChanged).toHaveBeenCalledTimes(4);
  expect(() => watcher.remove(id)).toThrow("no such alert");
  for (let i = 0; i < 100; i++) watcher.create(tick());
  expect(() => watcher.create(tick())).toThrow("не больше 100");
});

test("alerts that are over leave the table after 30 days", () => {
  const { watcher, price } = setup();
  price(99);
  watcher.create(tick());
  price(101);
  vi.setSystemTime(T0 + 30 * 24 * 60 * MIN);
  watcher.create(tick({ price: 200 }));
  expect(watcher.all()).toHaveLength(2);
  vi.setSystemTime(Date.now() + 1);
  watcher.create(tick({ price: 201 }));
  expect(watcher.all().map((a) => a.price)).toEqual([201, 200]);
});
