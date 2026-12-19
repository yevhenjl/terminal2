import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { WsListener, WsManager, WsStatus } from "@/lib/ws/ws-manager";
import { BybitBookEngine, type BybitSymbolAnswer } from "./book-engine";
import type { BybitSnapshot } from "./bybit-book";

/** The slice of `WsManager` the engine uses. */
class FakeWs {
  listeners = new Map<string, WsListener>();
  reconnected = new Set<(route: string) => void>();
  status = new Set<(route: string, status: WsStatus) => void>();
  routeStatus: WsStatus = "open";
  getStatus() { return this.routeStatus; }
  subscribe(_route: string, streams: string[], listener: WsListener) {
    for (const s of streams) this.listeners.set(s, listener);
    return () => { for (const s of streams) this.listeners.delete(s); };
  }
  onReconnected(fn: (route: string) => void) { this.reconnected.add(fn); return () => this.reconnected.delete(fn); }
  onStatus(fn: (route: string, status: WsStatus) => void) { this.status.add(fn); return () => this.status.delete(fn); }
  push(topic: string, u: number, b: [string, string][] = [], a: [string, string][] = []) {
    this.listeners.get(topic)?.({ topic, type: "delta", ts: u, data: { s: topic.split(".")[2], b, a, u, seq: u } });
  }
}

const snapshot = (u: number, b: [string, string][], a: [string, string][] = []): BybitSnapshot => ({ u, seq: u, ts: u, b, a });
const view = { from: 90, to: 110, heightPx: 80, tickSize: "0.1" };

let ws: FakeWs;
let fetchSymbol: ReturnType<typeof vi.fn<(symbol: string) => Promise<BybitSymbolAnswer>>>;
let fetchSnapshot: ReturnType<typeof vi.fn<(symbol: string, signal?: AbortSignal) => Promise<BybitSnapshot>>>;
let engine: BybitBookEngine;

beforeEach(() => {
  vi.useFakeTimers();
  ws = new FakeWs();
  fetchSymbol = vi.fn(async () => ({ state: "ok", bybitSymbol: "BTCUSDT", qtyMultiplier: 1 }) as BybitSymbolAnswer);
  fetchSnapshot = vi.fn(async () => snapshot(10, [["100", "2"]], [["101", "1"]]));
  engine = new BybitBookEngine({
    ws: ws as unknown as WsManager<string>, fetchSymbol: (s) => fetchSymbol(s), fetchSnapshot: (s, signal) => fetchSnapshot(s, signal), onChange: () => {},
  });
});
afterEach(() => {
  engine.close();
  vi.useRealTimers();
});

const TOPIC = "orderbook.full.BTCUSDT";

describe("BybitBookEngine", () => {
  it("subscribes the mapped topic, loads the snapshot once deltas flow and goes live", async () => {
    engine.open("BTCUSDT");
    expect(engine.status()).toBe("loading");
    await vi.advanceTimersByTimeAsync(0);
    expect(ws.listeners.has(TOPIC)).toBe(true);
    expect(fetchSnapshot).not.toHaveBeenCalled();
    ws.push(TOPIC, 10);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(engine.status()).toBe("live");
    ws.push(TOPIC, 11, [["99", "1"]]);
    const frame = engine.frame(view);
    expect(frame.status).toBe("live");
    expect(frame.step).toBe(1);
    expect(frame.bins.map((b) => [b.from, b.bidUsdt, b.askUsdt])).toEqual([[99, 99, 0], [100, 200, 0], [101, 0, 101]]);
    expect(frame.coverage).toEqual({ bid: 100, ask: 101 });
  });

  it("maps a multiplied contract onto the chart's prices", async () => {
    fetchSymbol.mockResolvedValue({ state: "ok", bybitSymbol: "SHIBUSDT", qtyMultiplier: 1 / 1000 });
    fetchSnapshot.mockResolvedValue(snapshot(10, [["0.01", "1000"]]));
    engine.open("1000SHIBUSDT");
    await vi.advanceTimersByTimeAsync(0);
    ws.push("orderbook.full.SHIBUSDT", 10);
    await vi.advanceTimersByTimeAsync(0);
    const frame = engine.frame({ from: 5, to: 15, heightPx: 40, tickSize: "0.001" });
    expect(frame.bins).toHaveLength(1);
    expect(frame.bins[0].from).toBe(10);
    expect(frame.bins[0].bidUsdt).toBeCloseTo(10, 9);
  });

  it("says absent for a symbol without a Bybit contract and subscribes nothing", async () => {
    fetchSymbol.mockResolvedValue({ state: "absent" });
    engine.open("XYZUSDT");
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("absent");
    expect(ws.listeners.size).toBe(0);
  });

  it("is unavailable while the mapping cannot be loaded, and tries again", async () => {
    fetchSymbol.mockRejectedValueOnce(new Error("503"));
    engine.open("BTCUSDT");
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("unavailable");
    await vi.advanceTimersByTimeAsync(DEFAULTS.book.bybit.retrySec * 1000);
    expect(fetchSymbol).toHaveBeenCalledTimes(2);
    expect(ws.listeners.has(TOPIC)).toBe(true);
    // and the retry really leads to a live book
    ws.push(TOPIC, 10);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(engine.status()).toBe("live");
  });

  it("asks again when a snapshot request hangs past its timeout", async () => {
    // a request that never answers by itself: only its abort ends it
    fetchSnapshot.mockImplementationOnce((_s, signal) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))));
    engine.open("BTCUSDT");
    await vi.advanceTimersByTimeAsync(0);
    ws.push(TOPIC, 10);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("loading");
    await vi.advanceTimersByTimeAsync(DEFAULTS.book.bybit.snapshotTimeoutSec * 1000 + 10);
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
    expect(engine.status()).toBe("live");
  });

  it("drops the book as soon as the socket is lost instead of showing it frozen", async () => {
    engine.open("BTCUSDT");
    await vi.advanceTimersByTimeAsync(0);
    ws.push(TOPIC, 10);
    await vi.advanceTimersByTimeAsync(0);
    ws.routeStatus = "reconnecting";
    for (const fn of ws.status) fn("book", "reconnecting");
    expect(engine.status()).toBe("resyncing");
    expect(engine.frame(view).bins).toEqual([]);
    // no snapshot requests while the socket is down
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
  });

  it("rebuilds itself within 2 s after a missed delta", async () => {
    engine.open("BTCUSDT");
    await vi.advanceTimersByTimeAsync(0);
    ws.push(TOPIC, 10);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("live");
    fetchSnapshot.mockResolvedValue(snapshot(14, [["100", "7"]]));
    ws.push(TOPIC, 13); // 11 and 12 were lost
    expect(engine.status()).toBe("resyncing");
    expect(engine.frame(view).bins).toEqual([]);
    ws.push(TOPIC, 14);
    await vi.advanceTimersByTimeAsync(0);
    ws.push(TOPIC, 15);
    await vi.advanceTimersByTimeAsync(DEFAULTS.book.bybit.resyncSec * 1000);
    expect(engine.status()).toBe("live");
    expect(engine.frame(view).bins[0].bidUsdt).toBe(700);
  });

  it("asks again for a snapshot that is older than the stream", async () => {
    fetchSnapshot.mockResolvedValueOnce(snapshot(3, [["100", "1"]]));
    engine.open("BTCUSDT");
    await vi.advanceTimersByTimeAsync(0);
    ws.push(TOPIC, 10);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("loading");
    await vi.advanceTimersByTimeAsync(DEFAULTS.book.bybit.snapshotRetryMs);
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
    expect(engine.status()).toBe("live");
  });

  it("starts over after a reconnect and is unavailable while the socket is down", async () => {
    engine.open("BTCUSDT");
    await vi.advanceTimersByTimeAsync(0);
    ws.push(TOPIC, 10);
    await vi.advanceTimersByTimeAsync(0);
    for (const fn of ws.status) fn("book", "down");
    expect(engine.status()).toBe("unavailable");
    for (const fn of ws.reconnected) fn("book");
    expect(engine.frame(view).bins).toEqual([]);
    fetchSnapshot.mockResolvedValue(snapshot(40, [["100", "3"]]));
    ws.push(TOPIC, 41);
    await vi.advanceTimersByTimeAsync(DEFAULTS.book.bybit.snapshotRetryMs);
    // 40 + 1 = 41: the snapshot fits the first delta after the reconnect
    expect(engine.status()).toBe("live");
    expect(engine.frame(view).bins[0].bidUsdt).toBe(300);
  });

  it("lets the old symbol go on a switch", async () => {
    engine.open("BTCUSDT");
    await vi.advanceTimersByTimeAsync(0);
    fetchSymbol.mockResolvedValue({ state: "ok", bybitSymbol: "ETHUSDT", qtyMultiplier: 1 });
    engine.open("ETHUSDT");
    await vi.advanceTimersByTimeAsync(0);
    expect([...ws.listeners.keys()]).toEqual(["orderbook.full.ETHUSDT"]);
  });
});
