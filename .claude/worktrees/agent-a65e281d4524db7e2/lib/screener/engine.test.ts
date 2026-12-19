import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolInfo } from "@/lib/exchange/binance/symbols";
import type { Ticker24h } from "@/lib/exchange/binance/tickers";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import type { TickersEvent } from "./events";
import { ScreenerEngine } from "./engine";

const quietLog = { info: vi.fn(), warn: vi.fn() };
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const info = (symbol: string): SymbolInfo => ({ symbol, baseAsset: symbol.replace("USDT", ""), tickSize: "0.01", pricePrecision: 2 });
const mini = (symbol: string, last: number, open = last, quoteVolume = 50_000_000) => ({
  e: "24hrMiniTicker", E: Date.now(), s: symbol, c: String(last), o: String(open), q: String(quoteVolume),
});

let server: FakeWsServer;
let clockOffsetMs: number;

function setup(over: { listed?: () => Promise<SymbolInfo[]>; tickers?: () => Promise<Ticker24h[]> } = {}) {
  const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
  const loadListed = vi.fn(over.listed ?? (async () => [info("BTCUSDT"), info("ETHUSDT")]));
  const loadTickers = vi.fn(over.tickers ?? (async () => []));
  const engine = new ScreenerEngine({
    ws, loadListed, loadTickers, now: () => Date.now() + clockOffsetMs, log: quietLog,
  });
  const events: TickersEvent[] = [];
  engine.onTickers((e) => events.push(e));
  return { engine, ws, loadListed, loadTickers, events };
}
const frame = (...items: ReturnType<typeof mini>[]) => server.push("market", items);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  server = new FakeWsServer();
  clockOffsetMs = 0;
  quietLog.warn.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("ScreenerEngine", () => {
  test("subscribes to !miniTicker@arr once, however often it is started", async () => {
    const { engine, loadListed } = setup();
    engine.start();
    engine.start();
    await advance(100);
    expect(server.subscriptionsOf("market")).toEqual(["!miniTicker@arr"]);
    expect(server.live).toHaveLength(1);
    expect(loadListed).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  test("lists only the listed symbols: TradFi, stablecoins and quarterlies never get a row", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100), mini("USDCUSDT", 1), mini("XAUUSDT", 3000));
    await advance(1000);
    expect(engine.snapshot().tickers.map((t) => t.symbol)).toEqual(["BTCUSDT"]);
    engine.stop();
  });

  test("a row carries last price, 24h change from the 24h open, and 24h turnover", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 110, 100, 123_456_789));
    await advance(1000);
    expect(engine.snapshot().tickers).toEqual([
      { symbol: "BTCUSDT", last: 110, change5mPct: null, change24hPct: 10, quoteVolume24h: 123_456_789 },
    ]);
    engine.stop();
  });

  test("before the first miniTicker frame the rows come from the 24h tickers", async () => {
    const { engine } = setup({
      tickers: async () => [{ symbol: "ETHUSDT", last: 2000, change24hPct: -1.5, quoteVolume24h: 9e8 }],
    });
    engine.start();
    await advance(100);
    expect(engine.snapshot().tickers).toEqual([
      { symbol: "ETHUSDT", last: 2000, change5mPct: null, change24hPct: -1.5, quoteVolume24h: 9e8 },
    ]);
    engine.stop();
  });

  test("5m change: price now against the price five minutes ago, per second buffer", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100));
    await advance(300_000); // Binance sends nothing for an unchanged symbol: the price carries over
    frame(mini("BTCUSDT", 105));
    await advance(1000);
    expect(engine.snapshot().tickers[0].change5mPct).toBeCloseTo(5, 1);
    engine.stop();
  });

  test("a symbol with less than five minutes of history has no 5m change", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100));
    await advance(120_000);
    frame(mini("BTCUSDT", 105));
    await advance(1000);
    expect(engine.snapshot().tickers[0].change5mPct).toBeNull();
    engine.stop();
  });

  test("every second it emits `tickers` with the rows that changed, stamped with exchange time", async () => {
    clockOffsetMs = 2500; // the exchange is 2.5 s ahead of this machine
    const { engine, events } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100), mini("ETHUSDT", 2000));
    await advance(1000);
    expect(events.filter((e) => e.tickers.length > 0)).toHaveLength(1);
    expect(events[0].tickers.map((t) => t.symbol).sort()).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(Math.abs(events[0].ts - (Date.now() + 2500))).toBeLessThanOrEqual(1000);

    frame(mini("BTCUSDT", 101));
    await advance(1000);
    expect(events).toHaveLength(2);
    expect(events[1].tickers.map((t) => t.symbol)).toEqual(["BTCUSDT"]);

    await advance(1000); // nothing moved: the event still comes (heartbeat, fresh `ts`), without rows
    expect(events).toHaveLength(3);
    expect(events[2].tickers).toEqual([]);
    expect(events[2].ts).toBeGreaterThan(events[1].ts);
    engine.stop();
  });

  test("a failed exchangeInfo load is retried and the engine recovers", async () => {
    let calls = 0;
    const { engine } = setup({
      listed: async () => {
        if (++calls === 1) throw new Error("offline");
        return [info("BTCUSDT")];
      },
    });
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100));
    await advance(1000);
    expect(engine.snapshot().tickers).toEqual([]);
    await advance(10_000);
    expect(engine.snapshot().tickers.map((t) => t.symbol)).toEqual(["BTCUSDT"]);
    engine.stop();
  });

  test("a message that is not a miniTicker frame is ignored", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    server.push("market", { e: "kline" });
    server.push("market", "garbage");
    frame(mini("BTCUSDT", 100));
    await advance(1000);
    expect(engine.snapshot().tickers).toHaveLength(1);
    engine.stop();
  });

  test("reports how many symbols it screens", async () => {
    const { engine } = setup();
    expect(engine.stats()).toEqual({ started: false, symbols: 0 });
    engine.start();
    await advance(100);
    expect(engine.stats()).toEqual({ started: true, symbols: 2 });
    engine.stop();
  });
});
