import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { EngineEvent } from "@/lib/screener/engine";
import type { SnapshotEvent, TickerRow, TickersEvent } from "@/lib/screener/events";
import { shutdown } from "./shutdown";
import { createStreamResponse } from "./stream";

const row = (symbol: string, last: number): TickerRow => ({
  symbol, last, change5mPct: 1.5, change24hPct: -2, quoteVolume24h: 1e8,
});

function fakeEngine() {
  const listeners = new Set<(e: EngineEvent) => void>();
  return {
    listeners,
    snapshot: (): SnapshotEvent => ({ ts: 111, tickers: [row("BTCUSDT", 100)], impulses: [], hourMoves: [], breakouts: [], warmup: { ready: 0, total: 0 }, rating: null, inPlay: null, waking: null, reversals: [], endedPlans: [], alerts: [], firings: [] }),
    onEvent: (fn: (e: EngineEvent) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit: (e: TickersEvent) => listeners.forEach((fn) => fn({ type: "tickers", data: e })),
    emitEvent: (e: EngineEvent) => listeners.forEach((fn) => fn(e)),
  };
}

/** Collects what the response writes, as text. */
function collect(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      text += decoder.decode(value);
    }
  })();
  return () => text;
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(globalThis, Symbol.for("scalp-terminal.shutdown")); // a stopped server stays stopped
});

test("is an uncached text/event-stream", () => {
  const res = createStreamResponse({ engine: fakeEngine(), signal: new AbortController().signal });
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  expect(res.headers.get("cache-control")).toContain("no-cache");
  void res.body?.cancel();
});

test("sends `snapshot` on connect, carrying the engine exchange-time ts", async () => {
  const res = createStreamResponse({ engine: fakeEngine(), signal: new AbortController().signal });
  const text = collect(res);
  await advance(0);
  const frame = text().split("\n\n")[0];
  expect(frame.split("\n")[0]).toBe("event: snapshot");
  const data = JSON.parse(frame.split("\n")[1].replace("data: ", ""));
  expect(data).toEqual({ ts: 111, tickers: [row("BTCUSDT", 100)], impulses: [], hourMoves: [], breakouts: [], warmup: { ready: 0, total: 0 }, rating: null, inPlay: null, waking: null, reversals: [], endedPlans: [], alerts: [], firings: [] });
});

test("forwards `diff` and `signal` under their own event names", async () => {
  const engine = fakeEngine();
  const res = createStreamResponse({ engine, signal: new AbortController().signal });
  const text = collect(res);
  await advance(0);
  const diff = { ts: 5, impulses: [], removed: ["SOLUSDT"], hourMoves: [], removedHourMoves: [], breakouts: [], removedBreakouts: [] };
  const signal = { ts: 6, signal: { id: "x", ts: 6, symbol: "SOLUSDT", kind: "impulse5m" as const, side: "long" as const, movePct: 5.2 } };
  engine.emitEvent({ type: "diff", data: diff });
  engine.emitEvent({ type: "signal", data: signal });
  await advance(0);
  expect(text()).toContain(`event: diff\ndata: ${JSON.stringify(diff)}\n\n`);
  expect(text()).toContain(`event: signal\ndata: ${JSON.stringify(signal)}\n\n`);
});

test("`retest` and `wokeUp` are for Telegram and do not reach the page", async () => {
  const engine = fakeEngine();
  const res = createStreamResponse({ engine, signal: new AbortController().signal });
  const reader = res.body!.getReader();
  await reader.read(); // snapshot
  engine.emitEvent({ type: "retest", data: { ts: 1, retests: [] } });
  engine.emitEvent({ type: "wokeUp", data: { ts: 1, rows: [] } });
  engine.emit({ ts: 222, tickers: [row("ETHUSDT", 2000)] });
  expect(new TextDecoder().decode((await reader.read()).value).split("\n")[0]).toBe("event: tickers");
  await reader.cancel();
});

test("forwards each engine `tickers` event", async () => {
  const engine = fakeEngine();
  const res = createStreamResponse({ engine, signal: new AbortController().signal });
  const text = collect(res);
  await advance(0);
  engine.emit({ ts: 222, tickers: [row("ETHUSDT", 2000)] });
  await advance(0);
  expect(text()).toContain(`event: tickers\ndata: ${JSON.stringify({ ts: 222, tickers: [row("ETHUSDT", 2000)] })}\n\n`);
});

test("sends a `: ping` comment every 15 s while nothing else happens", async () => {
  const res = createStreamResponse({ engine: fakeEngine(), signal: new AbortController().signal });
  const text = collect(res);
  await advance(14_999);
  expect(text()).not.toContain(": ping");
  await advance(1);
  expect(text()).toContain(": ping\n\n");
  await advance(15_000);
  expect(text().match(/: ping/g)).toHaveLength(2);
});

test("a client that goes away releases the engine listener and the heartbeat", async () => {
  const engine = fakeEngine();
  const abort = new AbortController();
  const res = createStreamResponse({ engine, signal: abort.signal });
  const text = collect(res);
  await advance(0);
  expect(engine.listeners.size).toBe(1);
  abort.abort();
  await advance(0);
  expect(engine.listeners.size).toBe(0);
  const before = text();
  await advance(60_000);
  expect(text()).toBe(before);
});

test("a client that does not read is cut off instead of buffering without limit", async () => {
  const engine = fakeEngine();
  const res = createStreamResponse({ engine, signal: new AbortController().signal });
  // never read from res.body
  for (let i = 0; i < 500; i++) engine.emit({ ts: i, tickers: [row("BTCUSDT", i)] });
  expect(engine.listeners.size).toBe(0);
  void res.body?.cancel();
});

test("does not send a Connection header (forbidden on HTTP/2)", () => {
  const res = createStreamResponse({ engine: fakeEngine(), signal: new AbortController().signal });
  expect(res.headers.get("connection")).toBeNull();
  void res.body?.cancel();
});

test("the stop of the server ends the streams, and one opened after it ends at once", async () => {
  const engine = fakeEngine();
  const open = () => createStreamResponse({ engine, signal: new AbortController().signal });
  const body = open().text();
  await advance(0);
  shutdown();
  expect(await body).toContain("event: snapshot");
  expect(engine.listeners.size).toBe(0);
  const late = open();
  expect(late.status).toBe(200); // an error status would make EventSource give up for good
  expect(await late.text()).toBe("");
  expect(engine.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
