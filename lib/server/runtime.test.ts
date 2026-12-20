import { afterEach, beforeEach, expect, test, vi } from "vitest";

// No network: Binance REST fails fast, and every WebSocket the engine opens is counted
vi.mock("@/lib/exchange/binance/rest", () => ({
  fetchBinance: async () => ({ ok: false, error: Response.json({}, { status: 502 }) }),
}));

let sockets = 0;
class CountingSocket {
  onopen = null; onmessage = null; onclose = null; onerror = null;
  constructor() { sockets++; }
  send() {}
  close() {}
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", CountingSocket);
  sockets = 0;
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("scalp-terminal.server-runtime")];
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("scalp-terminal.market-data")];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Next.js can load a module twice (instrumentation vs Route Handlers): two imports with a fresh module registry
test("both module copies get the same engine, which opens its connections once however often it is started", async () => {
  vi.resetModules();
  const first = await import("./runtime");
  vi.resetModules();
  const second = await import("./runtime");
  expect(second).not.toBe(first); // really two copies of the module

  const a = first.startScreener();
  const b = second.startScreener();
  first.startScreener();
  await vi.advanceTimersByTimeAsync(100);

  expect(b).toBe(a);
  // `/market` (miniTicker, markPrice) and `/public` (the rating's `!bookTicker`)
  expect(sockets).toBe(2);
  expect(a.stats().started).toBe(true);
  a.stop();
});
