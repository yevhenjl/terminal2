import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { migrate } from "@/lib/db/migrate";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import { parseRecording } from "@/lib/fixtures/recording";
import type { WsListener } from "@/lib/ws/ws-manager";
import { cascadeThreshold } from "./cascade";
import type { LiquidationMinute, SymbolLiquidationMinute } from "./events";
import { LiquidationFeed } from "./feed";
import { LiquidationHub } from "./hub";
import { candleLiquidations, liquidationMarkers, liquidationTier } from "./markers";
import { LiquidationStore } from "./store";
import { LiquidationTracker } from "./tracker";

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 17, 11); // the last history candle of the recording
const messages = JSON.parse(readFileSync("fixtures/binance/force-order-synthetic.json", "utf8")) as unknown[];

function memoryDb() {
  const db = new Database(":memory:");
  migrate(db);
  return db;
}

function setup(store: () => LiquidationStore) {
  let listener: WsListener | null = null;
  const streams: string[] = [];
  const log = { info: vi.fn(), warn: vi.fn() };
  const tracker = new LiquidationTracker({
    ws: { subscribe: (_route, names, l) => { streams.push(...names); listener = l; return () => { listener = null; }; } },
    store, log,
  });
  tracker.start();
  return { tracker, log, streams, push: (m: unknown) => listener?.(m) };
}

const row = (t: number, usdt: number, extra: Partial<SymbolLiquidationMinute> = {}): SymbolLiquidationMinute =>
  ({ symbol: "BTCUSDT", t, side: "long", usdt, count: 1, ...extra });

describe("LiquidationTracker + LiquidationStore (server)", () => {
  test("sums per symbol, minute and side; a tick publishes only the minutes that grew, with their whole totals", () => {
    const store = new LiquidationStore(memoryDb());
    const { tracker, push, streams } = setup(() => store);
    expect(streams).toEqual(["!forceOrder@arr"]);
    expect(tracker.tick(T0)).toBeNull();
    push(messages[0]);
    push(messages[2]);
    expect(tracker.tick(T0 + 1_000)).toEqual({
      ts: T0 + 1_000, rows: [row(T0, 22_740), { symbol: "ETHUSDT", t: T0, side: "long", usdt: 300_000, count: 1 }],
    });
    push(messages[1]);
    expect(tracker.tick(T0 + 2_000)?.rows).toEqual([row(T0, 31_834, { count: 2 })]);
    expect(tracker.tick(T0 + 3_000)).toBeNull();
  });

  test("a minute goes on across a restart", () => {
    const db = memoryDb();
    new LiquidationStore(db).add([row(T0, 100)], T0);
    expect(new LiquidationStore(db).add([row(T0, 50)], T0 + 5_000)).toEqual([row(T0, 150, { count: 2 })]);
  });

  test("rows older than 7 days are deleted, at most once an hour", () => {
    const store = new LiquidationStore(memoryDb());
    const stored = () => store.history("BTCUSDT").map((r) => r.t);
    store.add([row(T0, 1), row(T0 + 30 * MIN, 1)], T0 + 30 * MIN);
    const week = T0 + 7 * DAY;
    store.add([row(week, 1)], week);
    expect(stored()).toEqual([T0, T0 + 30 * MIN, week]); // exactly 7 days old: kept
    store.add([row(week + 31 * MIN, 1)], week + 31 * MIN);
    expect(stored()).toHaveLength(4); // within the hour after the last deletion
    store.add([row(week + 60 * MIN, 1)], week + 60 * MIN);
    expect(stored()).toEqual([week, week + 31 * MIN, week + 60 * MIN]);
  });

  test("a replayed recording is not deleted for being old", () => {
    const store = new LiquidationStore(memoryDb());
    store.add([row(T0, 1)], T0 + 90 * DAY);
    expect(store.history("BTCUSDT")).toHaveLength(1);
  });

  test("a changed payload is logged once instead of reading as a calm market", () => {
    const { tracker, push, log } = setup(() => new LiquidationStore(memoryDb()));
    push({ e: "forceOrder", o: {} });
    push({ e: "forceOrder", o: {} });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(tracker.tick(T0)).toBeNull();
  });

  test("a failed write loses nothing: the next tick writes and publishes it", () => {
    const store = new LiquidationStore(memoryDb());
    let broken = true;
    const { tracker, push, log } = setup(() => { if (broken) throw new Error("disk full"); return store; });
    push(messages[0]);
    expect(tracker.tick(T0)).toBeNull();
    push(messages[1]);
    expect(tracker.tick(T0 + 1_000)).toBeNull();
    expect(log.warn).toHaveBeenCalledTimes(1);
    broken = false;
    expect(tracker.tick(T0 + 2_000)?.rows).toEqual([row(T0, 31_834, { count: 2 })]);
  });
});

test("the last minute rolls: it does not start over with the clock's minute, and each side has its own sum", () => {
  const { tracker, push } = setup(() => new LiquidationStore(memoryDb()));
  const order = (S: "SELL" | "BUY", usdt: number) => push({ e: "forceOrder", o: { s: "BTCUSDT", S, ap: "1", z: String(usdt), T: 1 } });
  expect(tracker.lastMinute("BTCUSDT")).toEqual({ long: 0, short: 0 });
  order("SELL", 60_000);
  tracker.tick(T0 + 50_000);
  order("SELL", 50_000);
  order("BUY", 7000);
  tracker.tick(T0 + 70_000); // the next minute of the clock
  expect(tracker.lastMinute("BTCUSDT")).toEqual({ long: 110_000, short: 7000 });
  expect(tracker.lastMinute("ETHUSDT")).toEqual({ long: 0, short: 0 });
  tracker.tick(T0 + 109_999);
  expect(tracker.lastMinute("BTCUSDT").long).toBe(110_000);
  tracker.tick(T0 + 110_000);
  expect(tracker.lastMinute("BTCUSDT").long).toBe(50_000);
  tracker.tick(T0 + 130_000);
  expect(tracker.lastMinute("BTCUSDT")).toEqual({ long: 0, short: 0 });
});

describe("markers (PRD §8)", () => {
  test("liquidated longs are red above the candle, shorts green below; only a large sum is written out", () => {
    expect(liquidationMarkers([
      { t: T0, side: "long", usdt: 589_700, tier: "large" }, { t: T0, side: "short", usdt: 60_000, tier: "medium" },
    ])).toEqual([
      { time: T0 / 1000, shape: "circle", position: "aboveBar", color: "#ef5350", size: 2.5, text: "590K" },
      { time: T0 / 1000, shape: "circle", position: "belowBar", color: "#26a69a", size: 1.6 },
    ]);
  });

  test("sizes: small < 50K, medium < 500K, large from 500K on", () => {
    expect([49_999, 50_000, 499_999, 500_000].map(liquidationTier)).toEqual(["small", "medium", "medium", "large"]);
  });

  test("the fixture's liquidations sit on the recording's candles, on every timeframe", () => {
    const recording = parseRecording(readFileSync("fixtures/recording.jsonl", "utf8"));
    const store = new LiquidationStore(memoryDb());
    const { tracker, push } = setup(() => store);
    for (const m of messages) push(m);
    tracker.tick(T0 + 11 * MIN);
    const minutes = store.history("BTCUSDT");
    const candles = (interval: string) => {
      const entry = recording.rest.find((r) => r.path === "/fapi/v1/klines" && r.params.interval === interval)!;
      return parseKlineRows(entry.body, entry.at);
    };
    // the history ends at the 11:00 candle; the replay's 5m stream adds the next two
    const fiveMin = [...candles("5m"), { t: T0 + 5 * MIN }, { t: T0 + 10 * MIN }];
    expect(candleLiquidations(minutes, fiveMin, 5 * MIN)).toEqual([
      { t: T0, side: "long", usdt: 31_834, tier: "small" },
      { t: T0, side: "short", usdt: 91_040, tier: "medium" },
      { t: T0 + 5 * MIN, side: "long", usdt: 589_700, tier: "large" },
      { t: T0 + 5 * MIN, side: "short", usdt: 4_535, tier: "small" },
      { t: T0 + 10 * MIN, side: "short", usdt: 4_535, tier: "small" },
    ]);
    expect(candleLiquidations(minutes, candles("1h"), 60 * MIN)).toEqual([
      { t: T0, side: "long", usdt: 621_534, tier: "large" }, { t: T0, side: "short", usdt: 100_110, tier: "medium" },
    ]);
  });

  test("a minute whose candle is not on the chart gets no marker", () => {
    expect(candleLiquidations([{ t: T0, side: "long", usdt: 1e6, count: 1 }], [{ t: T0 + 5 * MIN }], 5 * MIN)).toEqual([]);
  });
});

describe("liq.cascade threshold (PRD §8, H11)", () => {
  test("max(100 000 USDT; 0.5 × the hour's average 1m turnover)", () => {
    expect(cascadeThreshold(0)).toBe(100_000);
    expect(cascadeThreshold(199_999)).toBe(100_000);
    expect(cascadeThreshold(200_000)).toBe(100_000);
    expect(cascadeThreshold(3_000_000)).toBe(1_500_000);
  });

  test("unknown while the turnover is", () => {
    expect(cascadeThreshold(null)).toBeNull();
  });
});

describe("LiquidationFeed (browser)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const minute = (t: number, usdt: number, count: number): LiquidationMinute => ({ t, side: "long", usdt, count });
  const flush = () => vi.advanceTimersByTimeAsync(0);

  test("reads the stored minutes on connect and after a reconnect; the fuller total of a minute wins in any order", async () => {
    const hub = new LiquidationHub();
    const answers: LiquidationMinute[][] = [[minute(T0, 100, 1)], [minute(T0, 300, 3), minute(T0 + MIN, 5, 1)]];
    const fetchHistory = vi.fn(async () => answers.shift()!);
    const onChange = vi.fn();
    const feed = new LiquidationFeed({ symbol: "BTCUSDT", hub, fetchHistory, onChange });
    feed.start();
    expect(fetchHistory).not.toHaveBeenCalled(); // rows sent before the stream is up would be missed
    hub.connected();
    hub.push([row(T0, 200, { count: 2 }), row(T0, 9e9, { symbol: "ETHUSDT", count: 9 })]);
    await flush();
    expect([...feed.minutes()].map((m) => m.usdt)).toEqual([200]); // the older stored total did not replace the live one
    hub.disconnected();
    hub.connected();
    await flush();
    expect([...feed.minutes()].map((m) => m.usdt)).toEqual([300, 5]);
    expect(feed.version()).toBe(onChange.mock.calls.length);
  });

  test("a failed request is repeated; nothing comes after stop", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const hub = new LiquidationHub();
    hub.connected();
    const fetchHistory = vi.fn(async (): Promise<LiquidationMinute[]> => { throw new Error("502"); });
    const onChange = vi.fn();
    const feed = new LiquidationFeed({ symbol: "BTCUSDT", hub, fetchHistory, onChange });
    feed.start();
    await flush();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    feed.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    hub.connected();
    hub.push([row(T0, 1)]);
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    expect(onChange).not.toHaveBeenCalled();
  });
});
