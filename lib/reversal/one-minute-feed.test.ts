import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Candle } from "@/lib/types";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import { ON_DEMAND_PROTOCOL, OneMinuteFeed, pickStreams, type OnDemandRoute } from "./one-minute-feed";
import { candlesAt, MIN, PUMP_AT } from "./testing/pump-fade";

const log = { info: vi.fn(), warn: vi.fn() };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(PUMP_AT + 10_000);
});
afterEach(() => vi.useRealTimers());

const page = (limit: number): Candle[] => {
  const { closed, forming } = candlesAt(Date.now(), 1, limit);
  return [...closed, ...(forming ? [forming] : [])].slice(-limit);
};
const kline = (symbol: string, k: Candle) => ({
  e: "kline", E: Date.now(), s: symbol,
  k: { t: k.t, i: "1m", x: k.closed, n: k.trades, o: `${k.o}`, h: `${k.h}`, l: `${k.l}`, c: `${k.c}`, v: `${k.v}`, q: `${k.qv}`, Q: `${k.takerBuyQv}` },
});

function setup(loadKlines = async (_: string, __: "1m", limit: number) => page(limit)) {
  const server = new FakeWsServer();
  const ws = new WsManager<OnDemandRoute>({ baseUrl: "wss://fake.test", protocol: ON_DEMAND_PROTOCOL, createSocket: server.createSocket, log });
  const load = vi.fn(loadKlines);
  const prices: [string, number][] = [];
  const feed = new OneMinuteFeed({ ws, loadKlines: load, onPrice: (s, p) => prices.push([s, p]), log });
  return { server, ws, feed, load, prices };
}

test("follows on one /market connection that opens with the first symbol: kline_1m and aggTrade of each", async () => {
  const { server, feed, prices } = setup();
  expect(server.connections).toHaveLength(0);
  feed.follow(new Set(["AUSDT"]));
  expect(feed.state("AUSDT")).toBe("loading");
  await vi.advanceTimersByTimeAsync(1000);
  expect(server.live.map((c) => c.url)).toEqual(["wss://fake.test/market/ws"]);
  expect(feed.state("AUSDT")).toBe("ok");
  expect(feed.candles("AUSDT")!.closed.at(-1)!.t).toBe(PUMP_AT - MIN);

  feed.follow(new Set(["AUSDT", "BUSDT"]));
  await vi.advanceTimersByTimeAsync(1000);
  expect(server.subscriptionsOf("market")).toEqual(["ausdt@aggTrade", "ausdt@kline_1m", "busdt@aggTrade", "busdt@kline_1m"]);

  server.push("market", { e: "aggTrade", E: 1, s: "AUSDT", a: 1, p: "101.5", q: "1", f: 1, l: 1, T: 1, m: false });
  expect(prices).toEqual([["AUSDT", 101.5]]);

  feed.follow(new Set(["BUSDT"]));
  await vi.advanceTimersByTimeAsync(1000);
  expect(server.subscriptionsOf("market")).toEqual(["busdt@aggTrade", "busdt@kline_1m"]);
  expect(feed.state("AUSDT")).toBe("none");
  expect(feed.candles("AUSDT")).toBeNull();
  feed.stop();
  await vi.advanceTimersByTimeAsync(1000);
  expect(server.subscriptionsOf("market")).toEqual([]);
});

test("live candles go on from the history; a missed close is loaded again", async () => {
  const { server, feed, load } = setup();
  feed.follow(new Set(["AUSDT"]));
  await vi.advanceTimersByTimeAsync(1000);
  const closedAt = (minute: number) => candlesAt(PUMP_AT + (minute + 1) * MIN, 1, 1).closed[0];
  server.push("market", kline("AUSDT", closedAt(0)));
  expect(feed.candles("AUSDT")!.closed.at(-1)!.t).toBe(PUMP_AT);
  vi.setSystemTime(PUMP_AT + 3 * MIN);
  server.push("market", kline("AUSDT", closedAt(2))); // minute 1 never came
  expect(feed.candles("AUSDT")).toBeNull();
  await vi.advanceTimersByTimeAsync(10);
  expect(feed.candles("AUSDT")!.closed.slice(-3).map((k) => (k.t - PUMP_AT) / MIN)).toEqual([0, 1, 2]);
  expect(load.mock.calls.map(([, , limit]) => limit)).toEqual([1500, 51]);
  feed.stop();
});

test("a failed load reads as «нет 1m данных» and is tried again after 10 s, then 20 s", async () => {
  let fail = true;
  const { feed, load } = setup(async (_, __, limit) => {
    if (fail) throw new Error("418");
    return page(limit);
  });
  feed.follow(new Set(["AUSDT"]));
  await vi.advanceTimersByTimeAsync(9000);
  expect(feed.state("AUSDT")).toBe("none");
  expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(load).toHaveBeenCalledTimes(2);
  fail = false;
  await vi.advanceTimersByTimeAsync(18_000);
  expect(load).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(2000);
  expect(feed.state("AUSDT")).toBe("ok");
  feed.stop();
});

test("a stream that went silent is replaced by REST, and reads as «нет 1m данных» while that fails too", async () => {
  let fail = false;
  const { feed, load } = setup(async (_, __, limit) => {
    if (fail) throw new Error("timeout");
    return page(limit);
  });
  feed.follow(new Set(["AUSDT"]));
  await vi.advanceTimersByTimeAsync(1000);
  const forward = async (minute: number) => {
    vi.setSystemTime(PUMP_AT + minute * MIN);
    feed.refresh(Date.now());
    await vi.advanceTimersByTimeAsync(10);
  };
  await forward(1.9); // the last candle is that of minute 0
  expect(load).toHaveBeenCalledTimes(1);
  await forward(2.1);
  expect(load.mock.calls.map(([, , limit]) => limit)).toEqual([1500, 51]);
  expect(feed.candles("AUSDT")!.closed.at(-1)!.t).toBe(PUMP_AT + MIN);
  fail = true;
  await forward(5);
  expect(feed.state("AUSDT")).toBe("none");
  expect(feed.candles("AUSDT")).toBeNull();
  feed.stop();
});

const want = (symbol: string, e: number, focus = false) => ({ symbol, e, focus });

test("the cap: Focus always, then the highest E", () => {
  const wanted = [want("LOW", 61), want("HIGH", 90), want("MINE", 60, true), want("MID", 75)];
  expect([...pickStreams(wanted, new Set(), 3)]).toEqual(["MINE", "HIGH", "MID"]);
  expect(pickStreams(wanted, new Set(), 20).size).toBe(4);
});

test("a symbol keeps its streams until another one's E is 5 points higher", () => {
  const has = new Set(["OLD"]);
  expect([...pickStreams([want("NEW", 74), want("OLD", 70)], has, 1)]).toEqual(["OLD"]);
  expect([...pickStreams([want("NEW", 76), want("OLD", 70)], has, 1)]).toEqual(["NEW"]);
});
