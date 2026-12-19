import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FixtureSocket, type StreamOpener } from "@/lib/fixtures/fixture-socket";
import { Player } from "@/lib/fixtures/player";
import type { WsEntry } from "@/lib/fixtures/recording";
import { ScreenerEngine } from "@/lib/screener/engine";
import { WsManager } from "@/lib/ws/ws-manager";
import { createStreamResponse } from "./stream";

// The server half of «price move on the exchange → Impulse in the UI ≤ 3 s» (PRD §10.7 acceptance, T14):
// a replayed miniTicker recording goes through the real WsManager, ScreenerEngine and `/api/stream`
// response; the time from the frame that crosses 5% to the `signal` SSE event is measured.
// The browser half (event → row on screen) is e2e/impulse.spec.ts.

const quietLog = { info: vi.fn(), warn: vi.fn() };
const mini = (symbol: string, last: number) => ({ e: "24hrMiniTicker", E: 0, s: symbol, c: String(last), o: "100", q: "500000000" });

// One frame a second: SOLUSDT flat at 100 for 90 s, then 105.5 (+5.5%), recorded at a known offset
const PUMP_AT_MS = 90_000;
const entries: WsEntry[] = Array.from({ length: 100 }, (_, i) => ({
  type: "ws", t: i * 1000, stream: "!miniTicker@arr",
  data: [mini("SOLUSDT", i * 1000 >= PUMP_AT_MS ? 105.5 : 100), mini("BTCUSDT", 100_000)],
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_400); // not on a second boundary: the tick and the frame do not line up
});
afterEach(() => vi.useRealTimers());

test("the frame that crosses 5% reaches the SSE stream as `signal` and `diff` within a second", async () => {
  let pumpDeliveredAt = 0;
  const opener: StreamOpener = (stream, speed, { onMessage }) => {
    const player = new Player(entries.filter((e) => e.stream === stream), {
      speed,
      onMessage: (entry) => {
        if (entry.t === PUMP_AT_MS) pumpDeliveredAt = Date.now();
        onMessage(JSON.stringify(entry.data));
      },
    });
    player.start();
    return { close: () => player.stop() };
  };
  const ws = new WsManager({ baseUrl: "wss://fixture", createSocket: () => new FixtureSocket({ speed: 1, openStream: opener }), log: quietLog });
  const engine = new ScreenerEngine({
    ws, now: () => Date.now(), log: quietLog,
    loadListed: async () => ["SOLUSDT", "BTCUSDT"].map((symbol) => ({ symbol, baseAsset: symbol, tickSize: "0.01", pricePrecision: 2 })),
    loadTickers: async () => [],
  });
  engine.start();

  const res = createStreamResponse({ engine, signal: new AbortController().signal });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const seen: { event: string; at: number; data: unknown }[] = [];
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (const frame of decoder.decode(value).split("\n\n").filter(Boolean)) {
        const [head, data] = frame.split("\n");
        if (head.startsWith("event: ")) seen.push({ event: head.slice(7), at: Date.now(), data: JSON.parse(data.slice(6)) });
      }
    }
  })();

  await vi.advanceTimersByTimeAsync(PUMP_AT_MS + 5000);
  expect(pumpDeliveredAt).toBeGreaterThan(0);
  const signal = seen.find((e) => e.event === "signal");
  expect(signal, "no `signal` event").toBeDefined();
  expect(signal!.at - pumpDeliveredAt).toBeGreaterThanOrEqual(0);
  expect(signal!.at - pumpDeliveredAt).toBeLessThanOrEqual(1000);
  expect(signal!.data).toMatchObject({ signal: { symbol: "SOLUSDT", kind: "impulse5m", side: "long", movePct: 5.5 } });
  const diff = seen.find((e) => e.event === "diff");
  expect(diff!.at).toBe(signal!.at);
  expect(seen.filter((e) => e.event === "signal")).toHaveLength(1); // the row stays, no repeat
  engine.stop();
  void reader.cancel();
});
