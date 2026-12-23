import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import rest from "@/fixtures/binance/klines-BTCUSDT-5m.json";
import stream from "@/fixtures/binance/kline-stream-BTCUSDT-5m.json";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import type { Candle } from "@/lib/types";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import { CandleFeed, type FeedStatus } from "./candle-feed";

const STEP = 300_000;
const history = parseKlineRows(rest.rows, rest.fetchedAt);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const quietLog = { info: vi.fn(), warn: vi.fn() };

let server: FakeWsServer;
beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeWsServer();
  quietLog.warn.mockClear();
});
afterEach(() => vi.useRealTimers());

function setup(fetchHistory: (limit: number, endTime?: number) => Promise<Candle[]>) {
  const manager = new WsManager({
    baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog, random: () => 0.5,
  });
  const log = {
    snapshots: [] as Candle[][], repairs: [] as Candle[][], olders: [] as { series: Candle[]; added: number }[], updates: [] as Candle[],
    statuses: [] as FeedStatus[], data: [] as number[],
  };
  const feed = new CandleFeed({
    symbol: "BTCUSDT", tf: "5m", stream: manager, fetchHistory, log: quietLog,
    onSnapshot: (c) => log.snapshots.push(c), onRepair: (c) => log.repairs.push(c),
    onOlder: (series, added) => log.olders.push({ series, added }),
    onUpdate: (c) => log.updates.push(c), onStatus: (s) => log.statuses.push(s),
    onData: (at) => log.data.push(at),
  });
  return { manager, feed, log };
}

describe("history load and live updates", () => {
  test("a candle closing during the history load is not lost", async () => {
    let resolveHistory!: (c: Candle[]) => void;
    const { log, feed } = setup(() => new Promise((r) => (resolveHistory = r)));
    feed.start();
    await advance(100);
    // Stream events arrive while the REST request is still in flight
    for (const e of stream.events) server.push("market", e);
    expect(log.snapshots).toHaveLength(0);

    resolveHistory(history);
    await advance(0);

    expect(log.snapshots).toHaveLength(1);
    const snap = log.snapshots[0];
    expect(snap).toHaveLength(31);
    expect(snap[29].closed).toBe(true);
    expect(snap[29].c).toBe(Number(stream.events[3].k.c));
    expect(snap[30].t).toBe(stream.events[4].k.t);
    expect(log.statuses).toEqual(["connecting", "live"]);
    expect(log.updates).toHaveLength(0);
  });

  test("after the snapshot every event goes to onUpdate and onData", async () => {
    const { log, feed } = setup(() => Promise.resolve(history));
    feed.start();
    await advance(100);
    server.push("market", stream.events[3]);
    server.push("market", stream.events[4]);
    expect(log.updates.map((c) => c.t)).toEqual([stream.events[3].k.t, stream.events[4].k.t]);
    expect(log.data).toHaveLength(2);
  });

  // The history can be older than the subscription (the first chart's is asked for before the page's scripts run)
  test("a candle that closed between the history and the first live event is loaded again", async () => {
    const forming = history.at(-1)!;
    const closed = { ...forming, c: forming.c + 5, closed: true };
    const fetchHistory = vi.fn<(limit: number) => Promise<Candle[]>>().mockResolvedValueOnce(history).mockResolvedValue([closed]);
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    const next = { ...stream.events[4], k: { ...stream.events[4].k, t: forming.t + STEP } };
    server.push("market", next);
    await advance(0);
    expect(fetchHistory.mock.calls.map(([limit]) => limit)).toEqual([1000, 50]);
    expect(log.repairs).toHaveLength(1);
    expect(log.repairs[0].slice(-2).map((c) => [c.t, c.c])).toEqual([[forming.t, closed.c], [next.k.t, Number(next.k.c)]]);
    expect(log.statuses.at(-1)).toBe("live");
    // only the first event is compared with the history: the stream itself misses nothing
    server.push("market", { ...next, k: { ...next.k, t: next.k.t + STEP } });
    await advance(0);
    expect(fetchHistory).toHaveBeenCalledTimes(2);
  });

  test("the same for a repair after a reconnect: a candle that closed between its answer and the first event is loaded again", async () => {
    const forming = history.at(-1)!;
    const closed = { ...forming, c: forming.c + 5, closed: true };
    const fetchHistory = vi.fn<(limit: number) => Promise<Candle[]>>()
      .mockResolvedValueOnce(history).mockResolvedValueOnce(history.slice(-50)).mockResolvedValue([closed]);
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    const event = (t: number) => ({ ...stream.events[4], k: { ...stream.events[4].k, t } });
    server.push("market", event(forming.t));
    server.dropAll();
    await advance(5000);
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    server.push("market", event(forming.t + STEP));
    await advance(0);
    expect(fetchHistory).toHaveBeenCalledTimes(3);
    expect(log.repairs.at(-1)!.at(-2)).toMatchObject({ t: forming.t, c: closed.c, closed: true });
  });

  test("a first event that comes while a repair runs is compared with the repair's answer", async () => {
    const forming = history.at(-1)!;
    const closed = { ...forming, c: forming.c + 5, closed: true };
    let answer!: (c: Candle[]) => void;
    const fetchHistory = vi.fn<(limit: number) => Promise<Candle[]>>().mockResolvedValueOnce(history)
      .mockImplementationOnce(() => new Promise((r) => (answer = r))).mockResolvedValue([closed]);
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    server.dropAll();
    await advance(5000);
    server.push("market", { ...stream.events[4], k: { ...stream.events[4].k, t: forming.t + STEP } });
    answer(history.slice(-50)); // still forming in it
    await advance(0);
    expect(fetchHistory).toHaveBeenCalledTimes(3);
    expect(log.repairs.at(-1)!.at(-2)).toMatchObject({ t: forming.t, c: closed.c, closed: true });
  });

  test("the same when the live events came before the history's answer", async () => {
    let resolveHistory!: (c: Candle[]) => void;
    const fetchHistory = vi.fn<(limit: number) => Promise<Candle[]>>()
      .mockImplementationOnce(() => new Promise((r) => (resolveHistory = r))).mockResolvedValue([{ ...history.at(-1)!, closed: true }]);
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    server.push("market", { ...stream.events[4], k: { ...stream.events[4].k, t: history.at(-1)!.t + STEP } });
    resolveHistory(history);
    await advance(0);
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    expect(log.repairs[0].at(-2)!.closed).toBe(true);
    expect(log.repairs[0].at(-1)!.t).toBe(history.at(-1)!.t + STEP);
  });

  test("ignores other symbols, other timeframes and non-kline frames", async () => {
    const { log, feed } = setup(() => Promise.resolve(history));
    feed.start();
    await advance(100);
    server.push("market", { ...stream.events[0], s: "ETHUSDT" });
    server.push("market", { ...stream.events[0], k: { ...stream.events[0].k, i: "15m" } });
    server.push("market", { result: null, id: 1 });
    expect(log.updates).toHaveLength(0);
    expect(log.data).toHaveLength(0);
  });

  test("an event for a candle older than the last one is dropped (the chart can only update the newest bar)", async () => {
    const { log, feed } = setup(() => Promise.resolve(history));
    feed.start();
    await advance(100);
    server.push("market", { ...stream.events[0], k: { ...stream.events[0].k, t: history[10].t } });
    expect(log.updates).toHaveLength(0);
  });

  test("invalid messages are logged and skipped, the stream keeps going", async () => {
    const { log, feed } = setup(() => Promise.resolve(history));
    feed.start();
    await advance(100);
    server.push("market", "not json at all");
    server.push("market", { ...stream.events[0], k: { ...stream.events[0].k, c: "NaN?" } });
    server.push("market", stream.events[3]);
    expect(quietLog.warn).toHaveBeenCalledTimes(2);
    expect(log.updates).toHaveLength(1);
    expect(server.live).toHaveLength(1);
    expect(log.statuses.at(-1)).toBe("live");
  });

  test("a failed history request reports an error and is retried until it works", async () => {
    const fetchHistory = vi.fn<(limit: number) => Promise<Candle[]>>()
      .mockRejectedValueOnce(new Error("503"))
      .mockRejectedValueOnce(new Error("503"))
      .mockResolvedValue(history);
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    expect(log.statuses).toEqual(["connecting", "error"]);
    expect(log.snapshots).toHaveLength(0);

    await advance(4000); // backoff 1 s + 2 s
    expect(fetchHistory).toHaveBeenCalledTimes(3);
    expect(log.snapshots).toHaveLength(1);
    expect(log.statuses).toEqual(["connecting", "error", "live"]);
  });

  test("stop unsubscribes, closes the connection and silences late callbacks", async () => {
    let resolveHistory!: (c: Candle[]) => void;
    const { log, feed } = setup(() => new Promise((r) => (resolveHistory = r)));
    feed.start();
    await advance(100);
    feed.stop();
    resolveHistory(history);
    await advance(100);
    expect(server.live).toHaveLength(0);
    expect(log.snapshots).toHaveLength(0);
    expect(log.statuses).toEqual(["connecting"]);
  });
});

// A market whose clock the tests drive: REST returns what exists "now", the stream gets events on demand
function market(startT: number) {
  const bar = (t: number, now: number): Candle => ({
    t, o: 100, h: 101, l: 99, c: 100 + ((t / STEP) % 7), v: 1, qv: 100, takerBuyQv: 50, trades: 5,
    closed: t + STEP <= now,
  });
  const restCandles = (limit: number): Candle[] => {
    const now = Date.now();
    const last = Math.floor(now / STEP) * STEP;
    return Array.from({ length: limit }, (_, i) => bar(last - (limit - 1 - i) * STEP, now)).filter((c) => c.t >= startT);
  };
  const event = (c: Candle) => ({
    e: "kline", E: Date.now(), s: "BTCUSDT",
    k: { t: c.t, i: "5m", x: c.closed, n: c.trades, o: String(c.o), h: String(c.h), l: String(c.l), c: String(c.c),
      v: String(c.v), q: String(c.qv), Q: String(c.takerBuyQv) },
  });
  const forming = () => restCandles(1)[0];
  return { restCandles, event, forming };
}

describe("resilience (PRD §5 step 6, §15)", () => {
  const T0 = 1_800_000_000_000 - (1_800_000_000_000 % STEP);
  const noGaps = (candles: Candle[]) => candles.forEach((c, i) => i > 0 && expect(c.t - candles[i - 1].t).toBe(STEP));

  test("forced disconnect: indicator goes yellow, the last 50 candles are reloaded, then live", async () => {
    vi.setSystemTime(T0 + 60_000);
    const m = market(T0 - 100 * STEP);
    const fetchHistory = vi.fn(async (limit: number) => m.restCandles(limit));
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    expect(log.statuses.at(-1)).toBe("live");

    server.dropAll();
    await advance(0);
    expect(log.statuses.at(-1)).toBe("reconnecting");
    await advance(2000);

    expect(fetchHistory).toHaveBeenLastCalledWith(50);
    expect(log.repairs).toHaveLength(1);
    expect(log.statuses.at(-1)).toBe("live");
    expect(server.subscriptionsOf("market")).toEqual(["btcusdt@kline_5m"]);
  });

  test("network off for 60 s across a candle close: the chart recovers without gaps", async () => {
    vi.setSystemTime(T0 + STEP - 30_000); // 30 s before a 5m candle closes
    const m = market(T0 - 100 * STEP);
    const { log, feed } = setup(async (limit) => m.restCandles(limit));
    feed.start();
    await advance(100);
    server.push("market", m.event(m.forming()));

    server.refusing = true;
    server.dropAll();
    await advance(60_000); // the candle closes and the next one opens while we are blind
    expect(log.statuses.at(-1)).toBe("disconnected"); // red after repeated failures

    server.refusing = false;
    await advance(40_000);
    expect(log.statuses.at(-1)).toBe("live");

    expect(log.repairs).toHaveLength(1);
    const series = log.repairs[0];
    noGaps(series);
    expect(series.at(-1)!.t).toBe(m.forming().t);
    expect(series.find((c) => c.t === T0)!.closed).toBe(true);
    // and live events keep extending the chart afterwards
    server.push("market", m.event(m.forming()));
    expect(log.updates.at(-1)!.t).toBe(m.forming().t);
  });

  test("a failing repair request is retried and the chart still ends up complete", async () => {
    vi.setSystemTime(T0 + 60_000);
    const m = market(T0 - 100 * STEP);
    let failRepair = false;
    const { log, feed } = setup(async (limit) => {
      if (failRepair && limit === 50) throw new Error("503");
      return m.restCandles(limit);
    });
    feed.start();
    await advance(100);

    failRepair = true;
    server.dropAll();
    await advance(3000);
    expect(log.statuses.at(-1)).toBe("error");
    failRepair = false;
    await advance(5000);
    expect(log.statuses.at(-1)).toBe("live");
    expect(log.repairs).toHaveLength(1);
  });

  test("a second outage during a repair triggers another repair", async () => {
    vi.setSystemTime(T0 + 60_000);
    const m = market(T0 - 100 * STEP);
    let release!: () => void;
    let slow = false;
    const fetchHistory = vi.fn(async (limit: number) => {
      const candles = m.restCandles(limit);
      if (slow && limit === 50) await new Promise<void>((r) => (release = r));
      return candles;
    });
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);

    slow = true;
    server.dropAll();
    await advance(2000); // first repair request is now hanging
    server.dropAll(); // second outage while it is in flight
    await advance(3000);
    slow = false;
    release();
    await advance(100);
    const repairCalls = fetchHistory.mock.calls.filter(([l]) => l === 50).length;
    expect(repairCalls).toBe(2);
    expect(log.statuses.at(-1)).toBe("live");
  });

  test("events during the repair request are kept", async () => {
    vi.setSystemTime(T0 + 60_000);
    const m = market(T0 - 100 * STEP);
    let release!: () => void;
    let slow = false;
    const { log, feed } = setup(async (limit) => {
      const candles = m.restCandles(limit);
      if (slow && limit === 50) await new Promise<void>((r) => (release = r));
      return candles;
    });
    feed.start();
    await advance(100);

    slow = true;
    server.dropAll();
    await advance(2000);
    const newer = { ...m.forming(), c: 555 };
    server.push("market", m.event(newer));
    release();
    await advance(0);
    expect(log.repairs[0].at(-1)!.c).toBe(555);
  });
});

describe("older history (PRD §5 step 5)", () => {
  const candleAt = (t: number): Candle => ({ ...history[0], t });
  // `count` candles ending right before `endTime`, oldest first
  const pageBefore = (endTime: number, count: number) =>
    Array.from({ length: count }, (_, i) => candleAt(endTime + 1 - (count - i) * STEP));

  test("loads 500 candles ending right before the first one and prepends them", async () => {
    const calls: [number, number | undefined][] = [];
    const { log, feed } = setup((limit, endTime) => {
      calls.push([limit, endTime]);
      return Promise.resolve(endTime === undefined ? history : pageBefore(endTime, limit));
    });
    feed.start();
    await advance(100);
    await feed.loadOlder();

    expect(calls[1]).toEqual([500, history[0].t - 1]);
    expect(log.olders).toHaveLength(1);
    expect(log.olders[0].added).toBe(500);
    const series = log.olders[0].series;
    expect(series).toHaveLength(530);
    expect(series.map((c) => c.t)).toEqual([...series.map((c) => c.t)].sort((a, b) => a - b));
    expect(series[500].t).toBe(history[0].t);
    expect(feed.candles()).toBe(series);
  });

  test("a page that overlaps the loaded series adds no duplicates", async () => {
    const { log, feed } = setup((limit, endTime) =>
      Promise.resolve(endTime === undefined ? history : [...pageBefore(endTime, limit - 1), history[0], history[1]]),
    );
    feed.start();
    await advance(100);
    await feed.loadOlder();
    const times = log.olders[0].series.map((c) => c.t);
    expect(new Set(times).size).toBe(times.length);
    expect(log.olders[0].added).toBe(499);
  });

  test("scroll events while a page is loading do not start another request", async () => {
    let resolvePage!: (c: Candle[]) => void;
    const fetchHistory = vi.fn((limit: number, endTime?: number) =>
      endTime === undefined ? Promise.resolve(history) : new Promise<Candle[]>((r) => (resolvePage = r)),
    );
    const { feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    const first = feed.loadOlder();
    void feed.loadOlder();
    void feed.loadOlder();
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    resolvePage([]);
    await first;
  });

  test("a short page means the start of trading: no more requests", async () => {
    const fetchHistory = vi.fn((limit: number, endTime?: number) =>
      Promise.resolve(endTime === undefined ? history : pageBefore(endTime, 40)),
    );
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    await feed.loadOlder();
    await feed.loadOlder();
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    expect(log.olders[0].added).toBe(40);
  });

  test("a jump far back loads everything up to the moment at once and adds it in one piece", async () => {
    const calls: [number, number | undefined][] = [];
    const { log, feed } = setup((limit, endTime) => {
      calls.push([limit, endTime]);
      return Promise.resolve(endTime === undefined ? history : pageBefore(endTime, limit));
    });
    feed.start();
    await advance(100);
    const until = history[0].t - 7500 * STEP;
    expect(await feed.loadOlder(until)).toBe(false);
    // 8 pages of 1000, 6 at a time
    expect(calls.slice(1)).toEqual(Array.from({ length: 8 }, (_, i) => [1000, history[0].t - 1 - i * 1000 * STEP]));
    expect(log.olders).toHaveLength(1);
    expect(log.olders[0].added).toBe(8000);
    const times = log.olders[0].series.map((c) => c.t);
    expect(times[0]).toBeLessThanOrEqual(until);
    expect(times.every((t, i) => i === 0 || t - times[i - 1] === STEP)).toBe(true);
  });

  test("a jump before the listing stops at the first candle and says that nothing is older", async () => {
    const listed = history[0].t - 1300 * STEP;
    const fetchHistory = vi.fn((limit: number, endTime?: number) =>
      Promise.resolve(endTime === undefined ? history : pageBefore(endTime, limit).filter((c) => c.t >= listed)));
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    expect(await feed.loadOlder(history[0].t - 20_000 * STEP)).toBe(true);
    expect(fetchHistory).toHaveBeenCalledTimes(1 + 6);
    expect(log.olders[0].series[0].t).toBe(listed);
    expect(await feed.loadOlder()).toBe(true);
    expect(fetchHistory).toHaveBeenCalledTimes(7);
  });

  test("a jump with a page that fails keeps those before it, without a hole, and goes on from there", async () => {
    let failing = true;
    const { log, feed } = setup((limit, endTime) => {
      if (endTime === undefined) return Promise.resolve(history);
      return failing && endTime < history[0].t - 1500 * STEP ? Promise.reject(new Error("503")) : Promise.resolve(pageBefore(endTime, limit));
    });
    feed.start();
    await advance(100);
    expect(await feed.loadOlder(history[0].t - 2500 * STEP)).toBe(false);
    expect(log.olders.map((o) => o.added)).toEqual([2000]);
    failing = false;
    await advance(60_000);
    await feed.loadOlder(history[0].t - 2500 * STEP);
    expect(log.olders.map((o) => o.added)).toEqual([2000, 1000]);
    const times = log.olders[1].series.map((c) => c.t);
    expect(times.every((t, i) => i === 0 || t - times[i - 1] === STEP)).toBe(true);
  });

  test("does nothing before the first snapshot", async () => {
    const fetchHistory = vi.fn(() => new Promise<Candle[]>(() => {}));
    const { feed } = setup(fetchHistory);
    feed.start();
    await feed.loadOlder();
    expect(fetchHistory).toHaveBeenCalledTimes(1);
  });

  test("a failed page is reported, not thrown, and tried again after a pause", async () => {
    let failing = true;
    const fetchHistory = vi.fn((limit: number, endTime?: number) => {
      if (endTime === undefined) return Promise.resolve(history);
      return failing ? Promise.reject(new Error("503")) : Promise.resolve(pageBefore(endTime, limit));
    });
    const { log, feed } = setup(fetchHistory);
    feed.start();
    await advance(100);
    await feed.loadOlder();
    expect(quietLog.warn).toHaveBeenCalled();
    expect(log.olders).toHaveLength(0);

    await feed.loadOlder(); // still cooling down
    expect(fetchHistory).toHaveBeenCalledTimes(2);

    failing = false;
    await advance(2_000);
    await feed.loadOlder();
    expect(log.olders).toHaveLength(1);
  });

  test("live updates keep working on the extended series", async () => {
    const { log, feed } = setup((limit, endTime) =>
      Promise.resolve(endTime === undefined ? history : pageBefore(endTime, limit)),
    );
    feed.start();
    await advance(100);
    await feed.loadOlder();
    server.push("market", stream.events[4]);
    expect(log.updates).toHaveLength(1);
    expect(feed.candles()?.at(-1)?.t).toBe(stream.events[4].k.t);
  });
});
