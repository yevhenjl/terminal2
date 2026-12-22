import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { AlertFiring } from "@/lib/alerts/events";
import { AlertStore } from "@/lib/alerts/store";
import { TickWatch } from "@/lib/alerts/tick-watch";
import { AlertWatcher } from "@/lib/alerts/watcher";
import { openDb } from "@/lib/db/open";
import { FixtureSocket, type StreamOpener } from "@/lib/fixtures/fixture-socket";
import { Player } from "@/lib/fixtures/player";
import type { WsEntry } from "@/lib/fixtures/recording";
import { ScreenerEngine } from "@/lib/screener/engine";
import type { PriceAlert } from "@/lib/types";
import { WsManager } from "@/lib/ws/ws-manager";
import { createStreamResponse } from "./stream";
import { collectSse } from "./testing/collect-sse";

// Ticket 34 acceptance: «Tick alert fires ≤ 1.5 s after crossing on fixture». The committed recording of BTCUSDT goes
// through the real WsManager, ScreenerEngine, AlertWatcher and `/api/stream`; the crossing is the first `@aggTrade`
// beyond the level, and the server knows only `!miniTicker@arr`.

const PLAYED_MS = 45_000;
const START_MS = 5000; // the alerts are set at this moment of the recording
const quietLog = { info: vi.fn(), warn: vi.fn() };
const entries = readFileSync("fixtures/recording.jsonl", "utf8").split("\n")
  .filter((line) => line.startsWith('{"type":"ws"')).map((line) => JSON.parse(line) as WsEntry).filter((e) => e.t < PLAYED_MS);
const trades = entries.filter((e) => e.stream === "btcusdt@aggTrade").map((e) => ({ t: e.t, price: Number((e.data as { p: string }).p) }));
const crossedAt = (level: number, side: "long" | "short") =>
  trades.find(({ t, price }) => t > START_MS && (side === "long" ? price >= level : price <= level))!.t;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_400);
});
afterEach(() => vi.useRealTimers());

test("the server: the trade that crosses the level reaches the SSE stream as `alert` within 1.5 s", async () => {
  const openStream: StreamOpener = (stream, speed, { onMessage }) => {
    const player = new Player(entries.filter((e) => e.stream === stream), { speed, onMessage: (e) => onMessage(JSON.stringify(e.data)) });
    player.start();
    return { close: () => player.stop() };
  };
  const ws = new WsManager({ baseUrl: "wss://fixture", createSocket: () => new FixtureSocket({ speed: 1, openStream }), log: quietLog });
  const db = openDb(":memory:");
  const alerts = new AlertWatcher({ ws, store: () => new AlertStore(db), loadCandles: async () => [], now: () => Date.now(), log: quietLog });
  const engine = new ScreenerEngine({
    ws, now: () => Date.now(), log: quietLog, alerts,
    loadListed: async () => [{ symbol: "BTCUSDT", baseAsset: "BTC", tickSize: "0.10", pricePrecision: 2 }],
    loadTickers: async () => [],
  });
  const startedAt = Date.now();
  engine.start();
  const { seen, cancel } = collectSse(createStreamResponse({ engine, signal: new AbortController().signal }));

  await vi.advanceTimersByTimeAsync(START_MS);
  const wanted = ([[45_497, "short"], [45_521, "long"], [45_531, "long"], [45_546, "long"], [45_566, "long"]] as const)
    .map(([price, side]) => ({ side, ...alerts.create({ symbol: "BTCUSDT", price, kind: side === "long" ? "crossUp" : "crossDown", trigger: "tick", repeat: false }) }));
  await vi.advanceTimersByTimeAsync(PLAYED_MS - START_MS);

  const fired = seen.filter((e) => e.event === "alert").map((e) => ({ at: e.at - startedAt, ...(e.data as AlertFiring) }));
  expect(fired).toHaveLength(wanted.length);
  for (const { id, price, side } of wanted) {
    const latency = fired.find((f) => f.alert.id === id)!.at - crossedAt(price, side);
    expect(latency, `alert at ${price}`).toBeGreaterThanOrEqual(0);
    expect(latency, `alert at ${price}`).toBeLessThanOrEqual(DEFAULTS.alerts.maxLatencyMs);
  }
  // each comes with its Hint
  const hints = seen.filter((e) => e.event === "hint").flatMap((e) => (e.data as { hints: { ruleId: string }[] }).hints);
  expect(hints.filter((h) => h.ruleId === "H27")).toHaveLength(wanted.length);
  engine.stop();
  ws.close();
  cancel();
});

test("the page: fires on the very trade, also on a wick that falls between two prices of the server", () => {
  const level = 45_541.3; // touched for less than a second; the server's price gets there 6 s later
  const alert: PriceAlert = { id: "a", symbol: "BTCUSDT", kind: "crossUp", trigger: "tick", repeat: false, price: level, createdTs: 0, active: true };
  const watch = new TickWatch();
  const first = trades.filter((t) => t.t > START_MS).find(({ t, price }) => watch.step([alert], price, t).length > 0);
  expect(first!.t).toBe(crossedAt(level, "long"));
});
