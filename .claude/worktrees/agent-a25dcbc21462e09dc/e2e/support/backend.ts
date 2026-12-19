import type { Page, WebSocketRoute } from "@playwright/test";
import type { Candle, TF } from "../../lib/types";

const TF_MS: Record<TF, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000 };

/** `count` ascending synthetic candles of `tf` ending at the one forming now, or right before `endTime`. */
export function makeCandles(tf: TF, count: number, endTime?: number): Candle[] {
  const step = TF_MS[tf];
  const lastOpen = endTime === undefined ? Math.floor(Date.now() / step) * step : Math.floor(endTime / step) * step;
  return Array.from({ length: count }, (_, i) => {
    const t = lastOpen - (count - 1 - i) * step;
    const base = 45_000 + Math.sin(t / step / 7) * 200;
    return {
      t, o: base, h: base + 30, l: base - 30, c: base + 10, v: 10, qv: 450_000, takerBuyQv: 200_000, trades: 100,
      closed: endTime !== undefined || i < count - 1,
    };
  });
}

export interface BackendOptions {
  /** Candles served for the first page (default 300, enough that the view is not at the left edge); older pages (with `endTime`) are always full. */
  initialBars?: number;
  /** Extra delay per `/api/klines` request, by timeframe. */
  klinesDelayMs?: (tf: TF, request: number) => number;
  /** funding interval served by `/api/funding`. */
  fundingIntervalHours?: number;
}

export interface Backend {
  klinesRequests: { tf: TF; limit: number; endTime?: number }[];
  /** Number of WebSocket connections the page opened to the /market route. */
  sockets: () => number;
  /** Messages sent by the page over the market socket. */
  messages: { method: string; params: string[] }[];
  /** Sends a payload to the page on the market socket. */
  push: (payload: unknown) => void;
}

/** Replaces `/api/*` and the Binance /market socket with synthetic data, so the test never needs the network. */
export async function mockBackend(page: Page, opts: BackendOptions = {}): Promise<Backend> {
  const backend: Backend = { klinesRequests: [], sockets: () => connections, messages: [], push: () => {} };
  let connections = 0;
  const active = new Set<WebSocketRoute>();
  backend.push = (payload) => { for (const ws of active) ws.send(JSON.stringify(payload)); };

  await page.route("**/api/klines*", async (route) => {
    const url = new URL(route.request().url());
    const tf = url.searchParams.get("tf") as TF;
    const limit = Number(url.searchParams.get("limit"));
    const endTime = url.searchParams.get("endTime");
    backend.klinesRequests.push({ tf, limit, ...(endTime && { endTime: Number(endTime) }) });
    const delay = opts.klinesDelayMs?.(tf, backend.klinesRequests.length) ?? 0;
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    const candles = endTime ? makeCandles(tf, limit, Number(endTime)) : makeCandles(tf, Math.min(limit, opts.initialBars ?? 300));
    await route.fulfill({ json: { candles } });
  });
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: [{ symbol: "BTCUSDT", tickSize: "0.10", pricePrecision: 2 }] } }),
  );
  await page.route("**/api/funding*", (route) =>
    route.fulfill({ json: { symbol: "BTCUSDT", intervalHours: opts.fundingIntervalHours ?? 8 } }),
  );
  await page.route("**/api/health", (route) =>
    route.fulfill({
      json: { rest: { status: "ok", retryAfterSec: 0, resumeAt: null }, clock: { offsetMs: 12, warning: false }, warnings: [] },
    }),
  );
  await page.route("**/api/time", (route) => route.fulfill({ json: { exchangeTime: Date.now() } }));
  await page.routeWebSocket(/fstream\.binance\.com\/market\/ws$/, (ws) => {
    connections++;
    active.add(ws);
    ws.onClose(() => active.delete(ws));
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw)) as { method: string; params?: string[]; id: number };
      ws.send(JSON.stringify({ result: null, id: msg.id }));
      if (msg.method === "SUBSCRIBE" || msg.method === "UNSUBSCRIBE") {
        backend.messages.push({ method: msg.method, params: msg.params ?? [] });
      }
    });
  });
  return backend;
}
