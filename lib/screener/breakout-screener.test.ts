import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { SymbolInfo } from "@/lib/exchange/binance/symbols";
import type { Ticker24h } from "@/lib/exchange/binance/tickers";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import { openDb } from "@/lib/db/open";
import { SignalJournal, type JournalEntry } from "@/lib/signals/journal";
import type { Candle, HtfTF, TF } from "@/lib/types";
import { BreakoutScreener, KLINE_PROTOCOL, type KlineRoute } from "./breakout-screener";
import { ScreenerEngine, type EngineEvent } from "./engine";

const quietLog = { info: vi.fn(), warn: vi.fn() };
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const TF_MS: Partial<Record<TF | HtfTF, number>> = { "5m": 300_000, "15m": 900_000, "1d": DAY };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const info = (symbol: string, onboardDate = NOW - 30 * DAY): SymbolInfo => ({ symbol, baseAsset: symbol, tickSize: "0.01", pricePrecision: 2, onboardDate });

/**
 * `limit` candles of `tf` ending with the forming one: a calm range 99.5…100.5 around 100. A «hot» symbol's
 * forming 15m candle trades at 101 with ten times the usual volume: a long Breakout as soon as it is warm.
 */
function history(tf: TF | HtfTF, limit: number, hot: boolean, now = Date.now()): Candle[] {
  const step = TF_MS[tf]!;
  const formingT = Math.floor(now / step) * step;
  return Array.from({ length: limit }, (_, i) => {
    const t = formingT - (limit - 1 - i) * step;
    const forming = i === limit - 1;
    const c = forming && hot && tf === "15m" ? 101 : 100;
    return { t, o: 100, h: Math.max(100.5, c), l: 99.5, c, v: 10, qv: forming && hot ? 50_000 : 1000, takerBuyQv: forming && hot ? 40_000 : 500, trades: 10, closed: !forming };
  });
}

function makeScreener(
  server: FakeWsServer, hot: Set<string>, loads: { symbol: string; tf: TF | HtfTF; limit: number; at: number }[] = [], journal?: SignalJournal,
  /** The daily candles of the HTF Zones; throws to fail the request. Default: the calm range. */
  daily?: (symbol: string, limit: number) => Candle[],
) {
  const ws = new WsManager<KlineRoute>({ baseUrl: "wss://fake.test", protocol: KLINE_PROTOCOL, createSocket: server.createSocket, log: quietLog });
  return new BreakoutScreener({
    ws, log: quietLog,
    loadKlines: async (symbol, tf, limit) => {
      loads.push({ symbol, tf, limit, at: Date.now() });
      await new Promise((r) => setTimeout(r, 150));
      if (tf === "1d" && daily) return daily(symbol, limit);
      return history(tf, limit, hot.has(symbol));
    },
    weightLimit: () => 2400,
    usedWeight1m: () => 0,
    ...(journal && { loadOpen: (since: number) => journal.open("breakout15m", since) }),
  });
}

test("the Universe: ≥ 20M turnover and listed ≥ 3 days; kline streams in batches of 200, ≥ 150 ms apart, on two connections", async () => {
  const server = new FakeWsServer();
  const screener = makeScreener(server, new Set());
  screener.start();
  const listed = [
    info("NEWUSDT", NOW - 2 * DAY), info("THINUSDT"),
    ...Array.from({ length: 450 }, (_, i) => info(`S${i}USDT`)),
  ];
  const turnover = (s: string) => (s === "THINUSDT" ? 19_000_000 : 30_000_000);
  screener.refreshUniverse(listed, turnover, NOW, true);
  expect(screener.members().size).toBe(450);
  expect(screener.members().has("NEWUSDT")).toBe(false);
  expect(screener.members().has("THINUSDT")).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);

  expect(server.live).toHaveLength(2);
  for (const conn of server.live) {
    expect(conn.url).toBe("wss://fake.test/market/ws");
    const subs = conn.sent.filter((m) => m.method === "SUBSCRIBE");
    expect(subs.map((m) => m.params!.length)).toEqual([200, 200, 50]);
    const times = conn.sentAt.slice(0, 3);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(150);
  }
  const streams = server.live.flatMap((c) => [...c.subscriptions]);
  expect(streams).toContain("s0usdt@kline_15m");
  expect(streams).toContain("s0usdt@kline_5m");
  expect(screener.warmup().total).toBe(450);
  screener.stop();
});

test("a warm symbol loads its 365 daily candles for the HTF Zones once per UTC day, 60 s after the day opens", async () => {
  const server = new FakeWsServer();
  const loads: { symbol: string; tf: TF | HtfTF; limit: number; at: number }[] = [];
  const screener = makeScreener(server, new Set(), loads);
  screener.start();
  screener.refreshUniverse([info("AUSDT")], () => 3e7, NOW, true);
  screener.tick(Date.now(), () => 100); // not warm yet: no daily load
  await vi.advanceTimersByTimeAsync(5000);
  expect(loads.filter((l) => l.tf === "1d")).toEqual([]);
  screener.tick(Date.now(), () => 100);
  await vi.advanceTimersByTimeAsync(2000);
  screener.tick(Date.now(), () => 100);
  await vi.advanceTimersByTimeAsync(2000);
  expect(loads.filter((l) => l.tf === "1d").map((l) => `${l.symbol}:${l.limit}`)).toEqual(["AUSDT:365"]);
  const nextDay = Math.floor(Date.now() / DAY) * DAY + DAY;
  screener.tick(nextDay + 30_000, () => 100); // the closing kline may not be final yet
  await vi.advanceTimersByTimeAsync(1000);
  expect(loads.filter((l) => l.tf === "1d")).toHaveLength(1);
  screener.tick(nextDay + 61_000, () => 100);
  await vi.advanceTimersByTimeAsync(1000);
  expect(loads.filter((l) => l.tf === "1d")).toHaveLength(2);
  screener.stop();
});

/**
 * Daily candles with a resistance zone 101.2–101.55 of S 7 just above the breakout level H_N = 100.5 (the hand-computed
 * case of `zones.test.ts` scaled by 0.1, plus a third pivot high: ATR 1, three reactions, the last one recent), the
 * forming day last.
 */
function dailyWithZone(limit: number): Candle[] {
  const scale = (p: number) => Math.round((101.2 + (p - 103.5) * 0.1) * 1e6) / 1e6;
  const rows: [number, number, number, number][] = Array.from({ length: limit }, () => [103, 93, 98, 98]);
  const at = limit - 25; // the 24 rows of the case are the last closed days
  rows[at + 5] = [106, 96, 104, 98];
  rows[at + 6] = [104, 94, 96, 104];
  rows[at + 7] = [101, 91, 98, 96];
  rows[at + 14] = [106.5, 96.5, 104.5, 98];
  rows[at + 15] = [105, 95, 97, 104.5];
  rows[at + 20] = [106, 96, 104, 98];
  rows[at + 21] = [104, 94, 96, 104];
  rows[at + 22] = [101, 91, 98, 96];
  return history("1d", limit, false).map((k, i) => {
    const [h, l, c, o] = rows[i].map(scale);
    return { ...k, o, h, l, c };
  });
}

test("the HTF Zones reach the Breakout Strength: −5 when a strong resistance zone stands right behind the level", async () => {
  const strength = async (daily?: (symbol: string, limit: number) => Candle[]) => {
    const screener = makeScreener(new FakeWsServer(), new Set(["AUSDT"]), [], undefined, daily);
    screener.start();
    screener.refreshUniverse([info("AUSDT")], () => 5e7, Date.now(), true);
    await vi.advanceTimersByTimeAsync(2000);
    screener.tick(Date.now(), () => 101); // warm: queues the daily load
    await vi.advanceTimersByTimeAsync(2000);
    screener.tick(Date.now(), () => 101);
    const row = screener.rows().find((r) => r.symbol === "AUSDT");
    screener.stop();
    return row?.strength;
  };
  const flat = await strength((_, limit) => history("1d", limit, false));
  const withZone = await strength((_, limit) => dailyWithZone(limit));
  expect(flat).toBeTypeOf("number");
  expect(withZone).toBe(flat! - 5);
});

test("a failed daily load is not tried again for 5 minutes; the strength goes without zones meanwhile", async () => {
  const loads: { symbol: string; tf: TF | HtfTF; limit: number; at: number }[] = [];
  let fail = true;
  const screener = makeScreener(new FakeWsServer(), new Set(), loads, undefined, (_, limit) => {
    if (fail) throw new Error("418");
    return history("1d", limit, false);
  });
  screener.start();
  screener.refreshUniverse([info("AUSDT")], () => 3e7, Date.now(), true);
  await vi.advanceTimersByTimeAsync(2000);
  const daily = () => loads.filter((l) => l.tf === "1d").length;
  screener.tick(Date.now(), () => 100);
  await vi.advanceTimersByTimeAsync(1000);
  expect(daily()).toBe(1);
  for (let i = 0; i < 290; i++) {
    screener.tick(Date.now(), () => 100);
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(daily()).toBe(1);
  fail = false;
  await vi.advanceTimersByTimeAsync(15_000);
  screener.tick(Date.now(), () => 100);
  await vi.advanceTimersByTimeAsync(1000);
  expect(daily()).toBe(2);
  screener.stop();
});

test("warm-up loads 200 closed 15m + 300 closed 5m candles per symbol (limit 201 / 301), largest turnover first", async () => {
  const server = new FakeWsServer();
  const loads: { symbol: string; tf: TF | HtfTF; limit: number; at: number }[] = [];
  const screener = makeScreener(server, new Set(), loads);
  screener.start();
  screener.refreshUniverse([info("AUSDT"), info("BUSDT"), info("CUSDT")], (s) => ({ AUSDT: 3e7, BUSDT: 9e7, CUSDT: 5e7 })[s] ?? 0, NOW, true);
  expect(screener.warmup()).toEqual({ ready: 0, total: 3 });
  await vi.advanceTimersByTimeAsync(5000);
  expect(loads.filter((l) => l.tf === "15m").map((l) => l.symbol)).toEqual(["BUSDT", "CUSDT", "AUSDT"]);
  expect(new Set(loads.map((l) => `${l.tf}:${l.limit}`))).toEqual(new Set(["15m:201", "5m:301"]));
  expect(screener.warmup()).toEqual({ ready: 3, total: 3 });
  expect(screener.rvol5m("AUSDT", Date.now())).not.toBeNull();
  screener.stop();
});

test("after a restart, a Breakout is on the stream ≤ 60 s later (500 symbols, the hot one among the larger)", async () => {
  const symbols = Array.from({ length: 500 }, (_, i) => `S${String(i).padStart(3, "0")}USDT`);
  const hotSymbol = symbols[150]; // the 151st largest turnover
  const marketServer = new FakeWsServer();
  const klineServer = new FakeWsServer();
  const breakout = makeScreener(klineServer, new Set([hotSymbol]));
  const engine = new ScreenerEngine({
    ws: new WsManager({ baseUrl: "wss://fake.test", createSocket: marketServer.createSocket, log: quietLog }),
    loadListed: async () => symbols.map((s) => info(s)),
    loadTickers: async () => symbols.map((symbol, i): Ticker24h => ({ symbol, last: 100, change24hPct: 0, high24h: 100, low24h: 100, quoteVolume24h: 1e9 - i * 1e6 })),
    now: () => Date.now(),
    breakout,
    journal: (entries) => journal.push(...entries),
    log: quietLog,
  });
  const journal: JournalEntry[] = [];
  const events: { at: number; event: EngineEvent }[] = [];
  engine.onEvent((event) => events.push({ at: Date.now(), event }));
  const startedAt = Date.now();
  engine.start();
  await vi.advanceTimersByTimeAsync(60_000);

  const signal = events.find((e) => e.event.type === "signal" && e.event.data.signal.kind === "breakout15m");
  expect(signal, "no Breakout signal within 60 s").toBeDefined();
  expect(signal!.at - startedAt).toBeLessThanOrEqual(60_000);
  expect(signal!.event.type === "signal" && signal!.event.data.signal).toMatchObject({ symbol: hotSymbol, side: "long", state: "breaking", level: 100.5 });
  const row = engine.snapshot().breakouts.find((r) => r.symbol === hotSymbol);
  expect(row).toMatchObject({ state: "breaking", level: 100.5, distPct: 0.5 });
  expect(row!.rvol).toBeGreaterThan(1.5);
  // journaled in `signals` (PRD §10.4)
  expect(journal.find((j) => j.kind === "breakout15m")).toMatchObject({ symbol: hotSymbol, event: "raised", state: "breaking", side: "long" });
  // the warm-up is still running for the smaller symbols, and the stream says so
  const warmup = engine.snapshot().warmup;
  expect(warmup.total).toBe(500);
  expect(warmup.ready).toBeGreaterThan(150);
  expect(warmup.ready).toBeLessThan(500);
  engine.stop();
});

test("a symbol whose series goes stale ends its rows instead of freezing them; a 50-candle page repairs it", async () => {
  const server = new FakeWsServer();
  const loads: { symbol: string; tf: TF | HtfTF; limit: number; at: number }[] = [];
  const screener = makeScreener(server, new Set(["AUSDT"]), loads);
  screener.start();
  screener.refreshUniverse([info("AUSDT")], () => 5e7, NOW, true);
  await vi.advanceTimersByTimeAsync(2000);
  const events = screener.tick(Date.now(), () => 101);
  expect(events.map((e) => [e.type, e.row.state])).toEqual([["raised", "breaking"]]);

  // the stream skips a close: the 15m series is stale, the row ends at the next tick
  const formingT = Math.floor(Date.now() / 900_000) * 900_000;
  server.push("market", { e: "kline", E: Date.now(), s: "AUSDT", k: { t: formingT + 900_000, i: "15m", x: false, n: 1, o: "101", h: "101", l: "101", c: "101", v: "1", q: "100", Q: "50" } });
  expect(screener.warmup().ready).toBe(0);
  expect(screener.tick(Date.now(), () => 101).map((e) => e.type)).toEqual(["expired"]);
  expect(screener.rows()).toEqual([]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(loads.at(-1)).toMatchObject({ symbol: "AUSDT", tf: "15m", limit: 51 });
  screener.stop();
});

test("a restart takes the open Breakouts back from the journal: same id at once, no second `signal`", async () => {
  const journal = new SignalJournal(openDb(":memory:"));
  const run = async () => {
    const breakout = makeScreener(new FakeWsServer(), new Set(["AUSDT"]), [], journal);
    const engine = new ScreenerEngine({
      ws: new WsManager({ baseUrl: "wss://fake.test", createSocket: new FakeWsServer().createSocket, log: quietLog }),
      loadListed: async () => [info("AUSDT")],
      loadTickers: async () => [{ symbol: "AUSDT", last: 101, change24hPct: 0, high24h: 101, low24h: 101, quoteVolume24h: 5e7 }],
      now: () => Date.now(), journal: (entries) => journal.record(entries), breakout, log: quietLog,
    });
    const signals: string[] = [];
    engine.onEvent((e) => { if (e.type === "signal") signals.push(e.data.signal.id); });
    engine.start();
    const atStart = engine.snapshot().breakouts.map((r) => r.id);
    await vi.advanceTimersByTimeAsync(10_000);
    const rows = engine.snapshot().breakouts.map((r) => r.id);
    engine.stop();
    return { signals, atStart, rows };
  };
  const first = await run();
  expect(first.signals).toHaveLength(1);
  expect(first.atStart).toEqual([]);
  const second = await run();
  expect(second.atStart).toEqual(first.rows); // shown straight from the journal, before the warm-up
  expect(second.rows).toEqual(first.rows);
  expect(second.signals).toEqual([]);
  expect(journal.recent(100).filter((r) => r.event === "raised")).toHaveLength(1);
});

test("rating hooks: the closed 5m candles of a warm Universe symbol, and background jobs that wait behind the warm-up", async () => {
  const server = new FakeWsServer();
  const loads: { symbol: string; tf: TF | HtfTF; limit: number; at: number }[] = [];
  const screener = makeScreener(server, new Set(), loads);
  screener.start();
  screener.refreshUniverse([info("SOLUSDT")], () => 30_000_000, NOW, true);
  expect(screener.closed5m("SOLUSDT")).toBeNull(); // warming up
  const ran: string[] = [];
  expect(screener.schedule({ key: "SOLUSDT@tod", weight: 2, run: async () => { ran.push("tod"); } })).toBe(true);
  expect(screener.schedule({ key: "SOLUSDT@tod", weight: 2, run: async () => {} })).toBe(false); // already queued
  expect(screener.schedule({ key: "XRPUSDT@tod", weight: 2, run: async () => {} })).toBe(false); // not tracked
  await vi.advanceTimersByTimeAsync(5000);
  expect(ran).toEqual(["tod"]);
  expect(loads.map((l) => l.tf).slice(0, 2)).toEqual(["15m", "5m"]); // the warm-up went first
  expect(screener.closed5m("SOLUSDT")).toHaveLength(300);
  expect(screener.closed5m("XRPUSDT")).toBeNull();
  screener.stop();
});

test("a Focus symbol outside the Universe gets candles and daily levels, but no Breakout; both stay a while after it leaves", async () => {
  const server = new FakeWsServer();
  const screener = makeScreener(server, new Set(["THINUSDT"]));
  screener.start();
  const listed = [info("BIGUSDT"), info("THINUSDT")];
  const turnover = (s: string) => (s === "THINUSDT" ? 1_000_000 : 30_000_000);
  const step = (now: number, force = false) => {
    screener.refreshUniverse(listed, turnover, now, force);
    return screener.tick(now, () => 101);
  };
  step(NOW, true);
  expect(screener.candles5m("THINUSDT")).toBeNull();
  // not at the next refresh of the Universe in a minute: at once
  screener.follow(new Set(["THINUSDT"]));
  step(NOW + 1000);
  await vi.advanceTimersByTimeAsync(2000);
  expect(step(NOW + 3000)).toEqual([]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(server.live.flatMap((c) => [...c.subscriptions])).toContain("thinusdt@kline_5m");
  expect(screener.candles5m("THINUSDT")!.closed).toHaveLength(300);
  expect(screener.candles5m("THINUSDT")!.forming!.t).toBe(NOW);
  expect(screener.htfLevels("THINUSDT")).toMatchObject({ ph: 100.5, pl: 99.5 });
  // the Universe, its warm-up and the rating's candles are as before
  expect([...screener.members()]).toEqual(["BIGUSDT"]);
  expect(screener.warmup()).toEqual({ ready: 1, total: 1 });
  expect(screener.closed5m("THINUSDT")).toBeNull();
  expect(step(NOW + 4000)).toEqual([]);

  screener.follow(new Set());
  step(NOW + 65_000, true);
  expect(screener.candles5m("THINUSDT")).not.toBeNull();
  step(NOW + 65_000 + DEFAULTS.screener.universe.keepDroppedMin * 60_000, true);
  expect(screener.candles5m("THINUSDT")).toBeNull();
  screener.stop();
});
