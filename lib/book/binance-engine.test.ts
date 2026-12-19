import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WsListener, WsManager, WsStatus } from "@/lib/ws/ws-manager";
import type { BinanceSnapshot } from "./binance-book";
import { BinanceBookEngine, type BinanceBookKind } from "./binance-engine";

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
  push(stream: string, U: number, u: number, pu: number, b: [string, string][] = [], a: [string, string][] = []) {
    this.listeners.get(stream)?.({ stream, data: { e: "depthUpdate", E: u, T: u, s: "BTCUSDT", U, u, pu, b, a } });
  }
}

const DEPTH = "btcusdt@depth@100ms";
const RPI = "btcusdt@rpiDepth@500ms";
const snap = (id: number, bids: [string, string][], asks: [string, string][] = []): BinanceSnapshot => ({ lastUpdateId: id, ts: id, bids, asks });

let ws: FakeWs;
let fetchSnapshot: ReturnType<typeof vi.fn<(symbol: string, kind: BinanceBookKind, signal?: AbortSignal) => Promise<BinanceSnapshot>>>;
let engine: BinanceBookEngine;

beforeEach(() => {
  vi.useFakeTimers();
  ws = new FakeWs();
  fetchSnapshot = vi.fn(async () => snap(10, [["100", "2"]], [["101", "1"]]));
  engine = new BinanceBookEngine({
    ws: ws as unknown as WsManager<string>, fetchSnapshot: (s, k, signal) => fetchSnapshot(s, k, signal), onChange: () => {},
  });
});
afterEach(() => {
  engine.close();
  vi.useRealTimers();
});

describe("BinanceBookEngine", () => {
  it("subscribes @depth@100ms, loads the 1000-level snapshot once events flow and goes live", async () => {
    engine.open("BTCUSDT");
    expect(engine.status()).toBe("loading");
    expect(ws.listeners.has(DEPTH)).toBe(true);
    expect(ws.listeners.has(RPI)).toBe(false);
    ws.push(DEPTH, 8, 12, 7, [["99", "1"]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSnapshot).toHaveBeenCalledWith("BTCUSDT", "depth", expect.anything());
    expect(engine.status()).toBe("live");
    const book = engine.book("depth")!;
    expect([...book.bids].sort()).toEqual([[100, 2], [99, 1]].sort());
    expect(book.updateId()).toBe(12);
  });

  it("rebuilds the book within 2 s after a break in the pu chain", async () => {
    engine.open("BTCUSDT");
    ws.push(DEPTH, 8, 12, 7);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("live");
    // 13–15 is missed: 16–18 says pu = 15, the book is at 12
    fetchSnapshot.mockResolvedValue(snap(17, [["90", "5"]], [["110", "1"]]));
    ws.push(DEPTH, 16, 18, 15, [["91", "1"]]);
    expect(engine.status()).toBe("resyncing");
    expect(engine.book("depth")).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("live");
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
    expect([...engine.book("depth")!.bids].sort()).toEqual([[90, 5], [91, 1]].sort());
  });

  it("keeps asking until a snapshot fits, and is live again within 2 s of the gap", async () => {
    engine.open("BTCUSDT");
    ws.push(DEPTH, 8, 12, 7);
    await vi.advanceTimersByTimeAsync(0);
    // the first snapshot after the gap is already behind the stream, the second one fits
    fetchSnapshot.mockResolvedValueOnce(snap(14, [["1", "1"]])).mockResolvedValueOnce(snap(30, [["2", "1"]]));
    ws.push(DEPTH, 20, 25, 19);
    for (let t = 0, u = 25; t < 2000 && engine.status() !== "live"; t += 100, u += 5) {
      ws.push(DEPTH, u + 1, u + 5, u);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(engine.status()).toBe("live");
    expect(engine.book("depth")!.bids.get(2)).toBe(1);
  });

  it("rebuild() drops the book and makes it from a fresh snapshot (the tab is visible again)", async () => {
    engine.open("BTCUSDT");
    ws.push(DEPTH, 8, 12, 7);
    await vi.advanceTimersByTimeAsync(0);
    // a level the stream changed while the tab was throttled and the book missed
    engine.book("depth")!.bids.set(100, 99);
    engine.rebuild();
    expect(engine.book("depth")).toBeNull();
    expect(engine.status()).toBe("resyncing");
    fetchSnapshot.mockResolvedValue(snap(40, [["100", "3"], ["98", "4"]], [["101", "1"]]));
    ws.push(DEPTH, 38, 41, 37, [["97", "1"]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("live");
    const book = engine.book("depth")!;
    // exactly the new snapshot plus the event after it
    expect(new Map(book.bids)).toEqual(new Map([[100, 3], [98, 4], [97, 1]]));
    expect(new Map(book.asks)).toEqual(new Map([[101, 1]]));
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
  });

  it("keeps the RPI book on its own stream and snapshot only while the layer is on", async () => {
    engine.setRpi(true);
    engine.open("BTCUSDT");
    expect(ws.listeners.has(RPI)).toBe(true);
    fetchSnapshot.mockImplementation(async (_s, kind) => (kind === "rpi" ? snap(10, [["100", "5"]]) : snap(10, [["100", "2"]])));
    ws.push(DEPTH, 8, 12, 7);
    ws.push(RPI, 9, 11, 8);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.book("rpi")!.bids.get(100)).toBe(5);
    engine.setRpi(false);
    expect(ws.listeners.has(RPI)).toBe(false);
    expect(engine.book("rpi")).toBeNull();
    expect(engine.book("depth")!.bids.get(100)).toBe(2);
  });

  it("drops the book as soon as the socket is lost, is unavailable while it is down, and syncs after the reconnect", async () => {
    engine.open("BTCUSDT");
    ws.push(DEPTH, 8, 12, 7);
    await vi.advanceTimersByTimeAsync(0);
    for (const fn of ws.status) fn("binance-book", "reconnecting");
    expect(engine.book("depth")).toBeNull();
    expect(engine.status()).toBe("resyncing");
    for (const fn of ws.status) fn("binance-book", "down");
    expect(engine.status()).toBe("unavailable");
    fetchSnapshot.mockResolvedValue(snap(50, [["100", "1"]]));
    ws.push(DEPTH, 49, 52, 48);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("live");
  });

  it("is unavailable while Binance refuses the snapshot, and asks again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchSnapshot.mockRejectedValueOnce(new Error("429"));
    engine.open("BTCUSDT");
    ws.push(DEPTH, 8, 12, 7);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.status()).toBe("unavailable");
    await vi.advanceTimersByTimeAsync(5000);
    expect(engine.status()).toBe("live");
  });

  it("lets the old symbol go on a switch", async () => {
    engine.open("BTCUSDT");
    engine.open("ETHUSDT");
    expect(ws.listeners.has(DEPTH)).toBe(false);
    expect(ws.listeners.has("ethusdt@depth@100ms")).toBe(true);
  });
});
