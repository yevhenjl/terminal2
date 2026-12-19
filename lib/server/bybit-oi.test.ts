import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WsManager, type WsSocket } from "@/lib/ws/ws-manager";
import { BYBIT_PROTOCOL, BybitOiService, loadBybitInstruments } from "./bybit-oi";

const quiet = { info: () => {}, warn: () => {} };

/** A Bybit endpoint stand-in: records what the client sends and can push frames or drop the connection. */
class FakeBybit {
  sockets: (WsSocket & { url: string; sent: Record<string, unknown>[]; open: boolean })[] = [];
  refusing = false;
  createSocket = (url: string): WsSocket => {
    const socket = {
      url, sent: [] as Record<string, unknown>[], open: false,
      onopen: null, onmessage: null, onclose: null, onerror: null,
      send(data: string) { socket.sent.push(JSON.parse(data)); },
      close() { socket.open = false; },
    } as FakeBybit["sockets"][number];
    this.sockets.push(socket);
    setTimeout(() => {
      if (this.refusing) return socket.onerror?.(new Event("error"));
      socket.open = true;
      socket.onopen?.(new Event("open"));
    }, 0);
    return socket;
  };
  get live() { return this.sockets.filter((s) => s.open); }
  push(payload: unknown) {
    for (const s of this.live) s.onmessage?.(new MessageEvent("message", { data: JSON.stringify(payload) }));
  }
  drop() {
    for (const s of this.live) { s.open = false; s.onclose?.(new CloseEvent("close")); }
  }
  topics() { return this.live.flatMap((s) => s.sent.filter((m) => m.op === "subscribe").flatMap((m) => m.args as string[])).sort(); }
}

let bybit: FakeBybit;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 19, 10, 0, 30));
  bybit = new FakeBybit();
});
afterEach(() => vi.useRealTimers());

const snapshot = (symbol: string, oi: string, ts = Date.now()) =>
  ({ topic: `tickers.${symbol}`, type: "snapshot", ts, data: { symbol, openInterest: oi, openInterestValue: "1" } });
const delta = (symbol: string, oi: string) =>
  ({ topic: `tickers.${symbol}`, type: "delta", ts: Date.now(), data: { symbol, openInterest: oi } });

function setup(over: Partial<ConstructorParameters<typeof BybitOiService>[0]> = {}) {
  const ws = new WsManager<string>({ baseUrl: "wss://stream.bybit.test", protocol: BYBIT_PROTOCOL, createSocket: bybit.createSocket, log: quiet, random: () => 0.5 });
  const service = new BybitOiService({
    ws, now: () => Date.now(), log: quiet,
    loadBinance: async () => [
      { symbol: "BTCUSDT", baseAsset: "BTC", tickSize: "0.1", pricePrecision: 1 },
      { symbol: "1000SHIBUSDT", baseAsset: "1000SHIB", tickSize: "0.000001", pricePrecision: 6 },
      { symbol: "XYZUSDT", baseAsset: "XYZ", tickSize: "0.01", pricePrecision: 2 },
    ],
    loadInstruments: async () => [{ symbol: "BTCUSDT", baseCoin: "BTC" }, { symbol: "SHIBUSDT", baseCoin: "SHIB" }],
    ...over,
  });
  return { ws, service };
}

test("subscribes `tickers` of every mapped symbol on the public linear endpoint, in Bybit's format", async () => {
  const { service } = setup();
  service.start();
  await vi.advanceTimersByTimeAsync(50);
  expect(bybit.live.map((s) => s.url)).toEqual(["wss://stream.bybit.test/v5/public/linear"]);
  expect(bybit.topics()).toEqual(["tickers.BTCUSDT", "tickers.SHIBUSDT"]);
  expect(bybit.live[0].sent[0]).toMatchObject({ op: "subscribe", req_id: expect.any(String) });
  service.stop();
});

test("pings every 15 s (Bybit asks for 20) whatever the traffic", async () => {
  const { service } = setup();
  service.start();
  await vi.advanceTimersByTimeAsync(50);
  for (let i = 0; i < 4; i++) {
    bybit.push(delta("BTCUSDT", "1")); // traffic must not postpone the ping
    bybit.push({ success: true, ret_msg: "pong", op: "ping" }); // replies are not data
    await vi.advanceTimersByTimeAsync(10_000);
  }
  expect(bybit.live[0].sent.filter((m) => m.op === "ping")).toHaveLength(2);
  service.stop();
});

test("live OI in Binance units; absent and unavailable states", async () => {
  const { service } = setup();
  service.start();
  await vi.advanceTimersByTimeAsync(50);
  expect(service.live("BTCUSDT")).toEqual({ state: "unavailable" }); // no snapshot yet
  bybit.push(snapshot("BTCUSDT", "50000"));
  bybit.push(snapshot("SHIBUSDT", "2000000000"));
  expect(service.live("BTCUSDT")).toMatchObject({ state: "ok", oi: 50000 });
  // one Bybit SHIB is a thousandth of a Binance 1000SHIB
  expect(service.live("1000SHIBUSDT")).toMatchObject({ state: "ok", oi: 2_000_000 });
  expect(service.live("XYZUSDT")).toEqual({ state: "absent" });
  expect(await service.mappingFor("XYZUSDT")).toBeNull();
  expect(await service.mappingFor("BTCUSDT")).toEqual({ bybitSymbol: "BTCUSDT", qtyMultiplier: 1 });

  // Bybit outage: no crash, everything OI-based is unavailable
  bybit.refusing = true;
  bybit.drop();
  await vi.advanceTimersByTimeAsync(10);
  expect(service.live("BTCUSDT")).toEqual({ state: "unavailable" });
  expect(service.change15mPct("BTCUSDT")).toBeNull();
  service.stop();
});

test("Bybit unreachable from the start: the mapping is unknown, nothing throws", async () => {
  const { service } = setup({ loadInstruments: async () => { throw new Error("ECONNREFUSED"); } });
  service.start();
  await vi.advanceTimersByTimeAsync(50);
  expect(await service.mappingFor("BTCUSDT")).toBeUndefined();
  expect(service.live("BTCUSDT")).toEqual({ state: "unavailable" });
  expect(service.change15mPct("BTCUSDT")).toBeNull();
  expect(bybit.sockets).toHaveLength(0);
  service.stop();
});

test("disabled (FIXTURES=1): never connects, always unavailable", async () => {
  const { service } = setup({ enabled: false });
  service.start();
  await vi.advanceTimersByTimeAsync(50);
  expect(bybit.sockets).toHaveLength(0);
  expect(await service.mappingFor("BTCUSDT")).toBeUndefined();
  expect(service.live("BTCUSDT")).toEqual({ state: "unavailable" });
});

test("«изменение OI за 15 мин» compares with the sample of 15 minutes ago, in contracts", async () => {
  const { service } = setup();
  service.start();
  await vi.advanceTimersByTimeAsync(50);
  bybit.push(snapshot("BTCUSDT", "50000"));
  await vi.advanceTimersByTimeAsync(5000); // first sample
  expect(service.change15mPct("BTCUSDT")).toBeNull(); // nothing from 15 minutes ago yet
  for (let minute = 1; minute <= 15; minute++) {
    bybit.push(delta("BTCUSDT", String(50000 + minute * 100)));
    await vi.advanceTimersByTimeAsync(60_000);
  }
  // now 51500 against 50000 → +3%
  expect(service.change15mPct("BTCUSDT")).toBeCloseTo(3, 6);
  service.stop();
});

test("topics are split over connections so no subscription grows past Bybit's limits", async () => {
  const many = Array.from({ length: 650 }, (_, i) => `C${i}X`);
  const { service } = setup({
    loadBinance: async () => many.map((c) => ({ symbol: `${c}USDT`, baseAsset: c, tickSize: "1", pricePrecision: 0 })),
    loadInstruments: async () => many.map((c) => ({ symbol: `${c}USDT`, baseCoin: c })),
  });
  service.start();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(bybit.live).toHaveLength(3);
  expect(bybit.topics()).toHaveLength(650);
  for (const s of bybit.live) {
    for (const m of s.sent.filter((x) => x.op === "subscribe")) expect((m.args as string[]).length).toBeLessThanOrEqual(10);
  }
  service.stop();
});

test("instruments are read page by page with the cursor", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce({ list: [{ symbol: "BTCUSDT", contractType: "LinearPerpetual", status: "Trading", baseCoin: "BTC", quoteCoin: "USDT" }], nextPageCursor: "p2" })
    .mockResolvedValueOnce({ list: [{ symbol: "ETHUSDT", contractType: "LinearPerpetual", status: "Trading", baseCoin: "ETH", quoteCoin: "USDT" }], nextPageCursor: "" });
  expect((await loadBybitInstruments(fetch)).map((i) => i.symbol)).toEqual(["BTCUSDT", "ETHUSDT"]);
  expect(fetch.mock.calls[1][1]).toMatchObject({ cursor: "p2", category: "linear" });
});

test("a ticker that went quiet for a minute is unavailable, not a frozen value", async () => {
  const { service } = setup();
  service.start();
  await vi.advanceTimersByTimeAsync(50);
  bybit.push(snapshot("BTCUSDT", "50000"));
  bybit.push(snapshot("SHIBUSDT", "1"));
  await vi.advanceTimersByTimeAsync(30_000);
  bybit.push({ topic: "tickers.BTCUSDT", type: "delta", ts: Date.now(), data: { symbol: "BTCUSDT", lastPrice: "1" } });
  await vi.advanceTimersByTimeAsync(31_000);
  expect(service.live("BTCUSDT")).toMatchObject({ state: "ok", oi: 50000 }); // price-only deltas keep it alive
  expect(service.live("1000SHIBUSDT")).toEqual({ state: "unavailable" }); // nothing for 61 s
  service.stop();
});

test("a rejected subscribe chunk is retried topic by topic, so one bad topic does not sink the rest", async () => {
  const { service } = setup();
  service.start();
  await vi.advanceTimersByTimeAsync(50);
  const [socket] = bybit.live;
  const first = socket.sent.find((m) => m.op === "subscribe")!;
  bybit.push({ success: false, ret_msg: "Invalid symbol :[tickers.SHIBUSDT]", conn_id: "c", req_id: first.req_id, op: "subscribe" });
  await vi.advanceTimersByTimeAsync(10);
  const singles = socket.sent.filter((m) => m.op === "subscribe" && (m.args as string[]).length === 1).map((m) => (m.args as string[])[0]);
  expect(singles.sort()).toEqual(["tickers.BTCUSDT", "tickers.SHIBUSDT"]);
  // the bad one rejected again: given up, no endless loop
  const bad = socket.sent.find((m) => m.op === "subscribe" && (m.args as string[])[0] === "tickers.SHIBUSDT" && (m.args as string[]).length === 1)!;
  bybit.push({ success: false, ret_msg: "Invalid symbol", conn_id: "c", req_id: bad.req_id, op: "subscribe" });
  await vi.advanceTimersByTimeAsync(10);
  expect(socket.sent.filter((m) => m.op === "subscribe")).toHaveLength(3);
  service.stop();
});

test("«ΔOI 15м» falls back to the minute before when the 15-minute sample was missed (an outage)", async () => {
  const { service } = setup();
  service.start(); // 10:00:30
  await vi.advanceTimersByTimeAsync(50);
  bybit.push(snapshot("BTCUSDT", "50000"));
  await vi.advanceTimersByTimeAsync(5000); // minute 0 sampled at 10:00:35
  bybit.refusing = true;
  bybit.drop(); // Bybit gone for all of minute 1
  await vi.advanceTimersByTimeAsync(95_000); // 10:02:10
  bybit.refusing = false;
  while (bybit.live.length === 0) await vi.advanceTimersByTimeAsync(1000);
  expect(Date.now()).toBeLessThan(Date.UTC(2026, 11, 19, 10, 3)); // back before minute 3
  bybit.push(snapshot("BTCUSDT", "52000"));
  while (Date.now() < Date.UTC(2026, 11, 19, 10, 16, 10)) {
    bybit.push(delta("BTCUSDT", "52000"));
    await vi.advanceTimersByTimeAsync(10_000); // traffic inside the 20 s watchdog (the fake answers no ping)
  }
  // minute 16: minute 1 was never sampled, minute 0 stands in → 52000 / 50000
  expect(service.change15mPct("BTCUSDT")).toBeCloseTo(4, 6);
  service.stop();
});

test("ΔOI 45 min of the Breakout (PRD §10.3) reads the sample of 45 minutes ago; samples are kept that long", async () => {
  const { service } = setup();
  service.start();
  await vi.advanceTimersByTimeAsync(50);
  bybit.push(snapshot("BTCUSDT", "50000"));
  await vi.advanceTimersByTimeAsync(5000);
  for (let minute = 1; minute <= 45; minute++) {
    bybit.push(delta("BTCUSDT", String(50000 + minute * 100)));
    await vi.advanceTimersByTimeAsync(60_000);
  }
  // 54500 against 50000 → +9%; 15 minutes: 54500 against 53000
  expect(service.changePct("BTCUSDT", 45)).toBeCloseTo(9, 6);
  expect(service.change15mPct("BTCUSDT")).toBeCloseTo((54500 / 53000 - 1) * 100, 6);
  expect(service.changePct("BTCUSDT", 60)).toBeNull();
  service.stop();
});
