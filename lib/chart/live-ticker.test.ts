import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LiveTicker } from "./live-ticker";
import type { WsListener, WsRoute } from "@/lib/ws/ws-manager";

const aggTrade = (price: string, symbol = "BTCUSDT") => ({ e: "aggTrade", E: 1, s: symbol, p: price, q: "1", T: 5 });
const markPrice = (rate: string) => ({ e: "markPriceUpdate", E: 1, s: "BTCUSDT", p: "100.5", i: "100", r: rate, T: 9_000 });
const ticker = (pct: string) => ({ e: "24hrTicker", E: 1, s: "BTCUSDT", P: pct });

function fakeStream() {
  const subs: { route: WsRoute; streams: string[]; listener: WsListener; active: boolean }[] = [];
  return {
    subs,
    subscribe(route: WsRoute, streams: string[], listener: WsListener) {
      const sub = { route, streams, listener, active: true };
      subs.push(sub);
      return () => { sub.active = false; };
    },
    emit(message: unknown) {
      for (const s of subs) if (s.active) s.listener(message);
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("subscribes to aggTrade, markPrice and ticker of the symbol on the /market route", () => {
  const stream = fakeStream();
  new LiveTicker({ symbol: "ETHUSDT", stream, fetchFundingInterval: async () => 8 }).start();
  expect(stream.subs).toHaveLength(1);
  expect(stream.subs[0].route).toBe("market");
  expect(stream.subs[0].streams.sort()).toEqual(["ethusdt@aggTrade", "ethusdt@markPrice@1s", "ethusdt@ticker"]);
});

test("the last price follows aggTrade; events of other symbols are ignored", () => {
  const stream = fakeStream();
  const ticker_ = new LiveTicker({ symbol: "BTCUSDT", stream, fetchFundingInterval: async () => 8 });
  ticker_.start();
  expect(ticker_.snapshot().lastPrice).toBeNull();
  stream.emit(aggTrade("101.25"));
  stream.emit(aggTrade("999", "ETHUSDT"));
  expect(ticker_.snapshot().lastPrice).toBe(101.25);
});

test("trades with size, ids and side go to the trade listeners for the delta check; price-only ones do not", () => {
  const stream = fakeStream();
  const t = new LiveTicker({ symbol: "BTCUSDT", stream, fetchFundingInterval: async () => 8 });
  t.start();
  const trades: unknown[] = [];
  const off = t.subscribeTrades((trade) => trades.push(trade));
  stream.emit({ ...aggTrade("100.5"), f: 7, l: 9, m: true });
  stream.emit(aggTrade("101")); // no f / l / m
  stream.emit({ ...aggTrade("50", "ETHUSDT"), f: 1, l: 1, m: false });
  expect(trades).toEqual([{ firstId: 7, lastId: 9, qty: 1, sellerAggressor: true, time: 5, price: 100.5 }]);
  off();
  stream.emit({ ...aggTrade("100.5"), f: 10, l: 10, m: false });
  expect(trades).toHaveLength(1);
});

test("mark price, funding and 24h change are exposed; funding is normalised with the symbol's interval", async () => {
  const stream = fakeStream();
  const t = new LiveTicker({ symbol: "BTCUSDT", stream, fetchFundingInterval: async () => 4 });
  t.start();
  stream.emit(markPrice("0.0001"));
  stream.emit(ticker("-1.5"));
  // the interval has not arrived yet: a raw rate must not be shown as an 8 h rate
  expect(t.snapshot()).toMatchObject({ markPrice: 100.5, fundingRate: 0.0001, nextFundingTime: 9_000, changePct24h: -1.5, funding8h: null });
  await vi.advanceTimersByTimeAsync(0);
  expect(t.snapshot().funding8h).toBeCloseTo(0.0002, 12);
  expect(t.snapshot().fundingIntervalH).toBe(4);
});

test("a failed fundingInfo request is retried with backoff and funding stays unknown meanwhile", async () => {
  const stream = fakeStream();
  const fetchFundingInterval = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error("503")).mockResolvedValue(8);
  const t = new LiveTicker({ symbol: "BTCUSDT", stream, fetchFundingInterval, log: { warn: () => {}, info: () => {} } });
  t.start();
  stream.emit(markPrice("0.0001"));
  await vi.advanceTimersByTimeAsync(0);
  expect(t.snapshot().funding8h).toBeNull();
  await vi.advanceTimersByTimeAsync(2_000); // first backoff step is 1 s ±20%
  expect(fetchFundingInterval).toHaveBeenCalledTimes(2);
  expect(t.snapshot().funding8h).toBe(0.0001);
});

test("listeners are told about changes, and the snapshot is stable between changes", () => {
  const stream = fakeStream();
  const t = new LiveTicker({ symbol: "BTCUSDT", stream, fetchFundingInterval: async () => 8 });
  t.start();
  const listener = vi.fn();
  const off = t.subscribe(listener);
  const before = t.snapshot();
  expect(t.snapshot()).toBe(before);
  stream.emit(aggTrade("1"));
  expect(listener).toHaveBeenCalledTimes(1);
  expect(t.snapshot()).not.toBe(before);
  off();
  stream.emit(aggTrade("2"));
  expect(listener).toHaveBeenCalledTimes(1);
});

test("stop unsubscribes from the stream and cancels the pending retry", async () => {
  const stream = fakeStream();
  const fetchFundingInterval = vi.fn<() => Promise<number>>().mockRejectedValue(new Error("down"));
  const t = new LiveTicker({ symbol: "BTCUSDT", stream, fetchFundingInterval, log: { warn: () => {}, info: () => {} } });
  t.start();
  await vi.advanceTimersByTimeAsync(0);
  t.stop();
  expect(stream.subs[0].active).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchFundingInterval).toHaveBeenCalledTimes(1);
  stream.emit(aggTrade("5"));
  expect(t.snapshot().lastPrice).toBeNull();
});

test("a funding request left over from before a restart cannot start a second retry chain", async () => {
  const stream = fakeStream();
  const fetchFundingInterval = vi.fn<() => Promise<number>>().mockRejectedValue(new Error("down"));
  const t = new LiveTicker({ symbol: "BTCUSDT", stream, fetchFundingInterval, log: { warn: () => {}, info: () => {} } });
  t.start(); // strict mode: start, stop, start on the same instance
  t.stop();
  t.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchFundingInterval).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1_500); // one backoff step of 1 s ±20%: only the current chain retries
  expect(fetchFundingInterval).toHaveBeenCalledTimes(3);
});

test("price latency: our clock minus the event time of each trade, corrected by the clock offset", () => {
  const stream = fakeStream();
  let now = 1_000;
  const t = new LiveTicker({ symbol: "BTCUSDT", stream, fetchFundingInterval: async () => 8, now: () => now });
  t.start();
  expect(t.latency()).toBeNull();
  stream.emit({ ...aggTrade("100"), E: 900 });
  now = 2_000;
  stream.emit({ ...aggTrade("101"), E: 1_700 });
  stream.emit({ ...aggTrade("101", "ETHUSDT"), E: 0 }); // another symbol: not counted
  expect(t.latency()).toEqual({ count: 2, p50: 100, p95: 300, max: 300 });
  expect(t.latency(-50)).toMatchObject({ p50: 50, max: 250 });
});
