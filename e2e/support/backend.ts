import type { Page, WebSocketRoute } from "@playwright/test";
import type { Candle, HtfTF, Settings, TF } from "../../lib/types";
import { CONTEXT_KLINES_LIMIT } from "../../lib/context/context-strip";
import type { SignalHistories } from "../../lib/signals/history";
import { mockPublicSocket } from "./public-socket";
import { forceRealWebSocket } from "./real-websocket";
import { CHART_HINTS_OFF, mockSettings } from "./settings";

const TF_MS: Record<TF | HtfTF, number> = {
  "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000, "1w": 604_800_000,
};
// Binance weeks open on Monday 00:00 UTC, 4 days after the epoch (a Thursday)
const originOf = (tf: TF | HtfTF) => (tf === "1w" ? 4 * 86_400_000 : 0);

/** `count` ascending synthetic candles of `tf` ending at the one forming now, or right before `endTime`. */
export function makeCandles(tf: TF | HtfTF, count: number, endTime?: number): Candle[] {
  const step = TF_MS[tf];
  const origin = originOf(tf);
  const lastOpen = Math.floor(((endTime ?? Date.now()) - origin) / step) * step + origin;
  return Array.from({ length: count }, (_, i) => {
    const t = lastOpen - (count - 1 - i) * step;
    const base = 45_000 + Math.sin(t / step / 7) * 200;
    return {
      t, o: base, h: base + 30, l: base - 30, c: base + 10, v: 10, qv: 450_000, takerBuyQv: 200_000, trades: 100,
      closed: endTime !== undefined || i < count - 1,
    };
  });
}

/** Synthetic OI points on the candle grid of `tf`: the `count` closed candles before `beforeT` (default the forming one). */
export function makeOiPoints(tf: TF, count: number, beforeT?: number): { t: number; oi: number; oiUsdt: number }[] {
  const step = TF_MS[tf];
  const end = beforeT ?? Math.floor(Date.now() / step) * step;
  return Array.from({ length: count }, (_, i) => {
    const t = end - (count - i) * step;
    const oi = 22_000 + Math.sin(t / step / 11) * 300;
    return { t, oi, oiUsdt: oi * 45_000 };
  });
}

export interface BackendOptions {
  /** OI points in the first `/api/oi` page (default 300). */
  oiFirstPage?: number;
  /** OI points that exist in total; older pages run dry beyond it (default 5000). */
  oiDepth?: number;
  /** Candles served for the first page (default 300, enough that the view is not at the left edge); older pages (with `endTime`) are always full. */
  initialBars?: number;
  /** Candles served instead of the synthetic ones for a first page (no `endTime`) of a higher timeframe, or of 1m. */
  htfCandles?: Partial<Record<HtfTF | "1m", (limit: number) => Candle[]>>;
  /** Extra delay per `/api/klines` request, by timeframe. */
  klinesDelayMs?: (tf: TF | HtfTF, request: number) => number;
  /** funding interval served by `/api/funding`. */
  fundingIntervalHours?: number;
  /** Server settings the page starts with (default: the App. B defaults). */
  settings?: Partial<Settings>;
  /** Serve a small asset list (BTCUSDT, ETHUSDT) on `/api/stream`, so a test can pick a symbol in the right column. */
  assets?: boolean;
  /** Leave `/api/settings` to the real server (the restart test); default is an in-memory stand-in. */
  realSettings?: boolean;
  /** What the backtests say of the Signals (default: no run). */
  signalHistory?: SignalHistories;
  /** How Bybit's half of the OI sum answers (default `ok`; the sum then equals the Binance numbers). */
  bybit?: "ok" | "absent" | "unavailable";
}

export interface Backend {
  klinesRequests: { tf: TF | HtfTF; limit: number; endTime?: number }[];
  /** Symbols of the header context strip's 1m loads (PRD §4), kept out of `klinesRequests`. */
  contextKlines: string[];
  /** PUT bodies the page sent to the settings stand-in. */
  settingsPuts: Partial<Settings>[];
  /** `/api/oi` requests: the timeframe, `endTime` and `source` of each. */
  oiRequests: { tf: TF; endTime?: number; source?: string }[];
  /** Number of `/api/oi/live` requests, and the times they came at. */
  oiLiveAt: number[];
  /** Number of WebSocket connections the page opened to the /market route. */
  sockets: () => number;
  /** Messages sent by the page over the market socket. */
  messages: { method: string; params: string[] }[];
  /** Sends a payload to the page on the market socket. */
  push: (payload: unknown) => void;
}

/** Replaces `/api/*` and the Binance /market socket with synthetic data, so the test never needs the network. */
export async function mockBackend(page: Page, opts: BackendOptions = {}): Promise<Backend> {
  await forceRealWebSocket(page);
  await mockPublicSocket(page);
  const backend: Backend = {
    klinesRequests: [], contextKlines: [], settingsPuts: [], oiRequests: [], oiLiveAt: [], sockets: () => connections, messages: [], push: () => {},
  };
  let connections = 0;
  const active = new Set<WebSocketRoute>();
  backend.push = (payload) => { for (const ws of active) ws.send(JSON.stringify(payload)); };

  await page.route("**/api/klines*", async (route) => {
    const url = new URL(route.request().url());
    const tf = url.searchParams.get("tf") as TF | HtfTF;
    const limit = Number(url.searchParams.get("limit"));
    const endTime = url.searchParams.get("endTime");
    // the header context strip's BTC / ETH 1h reference: counted on its own, so the chart's requests stay readable
    if (tf === "1m" && limit === CONTEXT_KLINES_LIMIT && !endTime) {
      backend.contextKlines.push(url.searchParams.get("symbol") ?? "");
      return route.fulfill({ json: { candles: makeCandles("1m", limit) } });
    }
    backend.klinesRequests.push({ tf, limit, ...(endTime && { endTime: Number(endTime) }) });
    const delay = opts.klinesDelayMs?.(tf, backend.klinesRequests.length) ?? 0;
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    const custom = !endTime && opts.htfCandles?.[tf as HtfTF | "1m"];
    const candles = custom ? custom(limit)
      : endTime ? makeCandles(tf, limit, Number(endTime)) : makeCandles(tf, Math.min(limit, opts.initialBars ?? 300));
    await route.fulfill({ json: { candles } });
  });
  // the higher-timeframe levels (on by default) would add their own klines requests to every test, the chart Hints
  // their cards and sounds: off unless asked for
  if (!opts.realSettings) {
    backend.settingsPuts = await mockSettings(page, { htfLevels: "off", ...opts.settings, hints: { ...CHART_HINTS_OFF, ...opts.settings?.hints } });
  }
  await page.route("**/api/symbols*", (route) => {
    const wanted = new URL(route.request().url()).searchParams.get("symbol");
    const universe = ["BTCUSDT", "ETHUSDT"].filter((s) => !wanted || s === wanted);
    return route.fulfill({ json: { symbols: universe.map((symbol) => ({ symbol, tickSize: "0.10", pricePrecision: 2 })), tickers: [] } });
  });
  if (opts.assets) {
    await page.route("**/api/stream", (route) => {
      const tickers = ["BTCUSDT", "ETHUSDT"].map((symbol, i) => ({
        symbol, last: 1000 * (2 - i), change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1),
      }));
      const body = `retry: 1000\nevent: snapshot\ndata: ${JSON.stringify({ ts: Date.now(), tickers })}\n\n`;
      return route.fulfill({ status: 200, contentType: "text/event-stream", body });
    });
  }
  await page.route("**/api/oi/live*", async (route) => {
    backend.oiLiveAt.push(Date.now());
    const sum = new URL(route.request().url()).searchParams.get("source") === "sum";
    // 22 000 coins, plus one more per request so every refresh is visible
    await route.fulfill({
      json: { oi: 22_000 + backend.oiLiveAt.length, time: Date.now(), ...(sum && { bybit: opts.bybit ?? "ok" }) },
    });
  });
  await page.route("**/api/oi?*", async (route) => {
    const url = new URL(route.request().url());
    const tf = url.searchParams.get("tf") as TF;
    const endTime = url.searchParams.get("endTime");
    const source = url.searchParams.get("source");
    backend.oiRequests.push({ tf, ...(endTime && { endTime: Number(endTime) }), ...(source && { source }) });
    const depth = opts.oiDepth ?? 5000;
    const step = TF_MS[tf];
    const newest = Math.floor(Date.now() / step) * step;
    const available = endTime ? Math.max(0, depth - Math.round((newest - Number(endTime)) / step)) : depth;
    const count = Math.min(endTime ? 500 : (opts.oiFirstPage ?? 300), available);
    const points = makeOiPoints(tf, count, endTime ? Number(endTime) : undefined);
    if (source !== "sum") return route.fulfill({ json: { points } });
    const bybit = opts.bybit ?? "ok";
    await route.fulfill({ json: { points: bybit === "unavailable" ? [] : points, bybit } });
  });
  await page.route("**/api/funding*", (route) =>
    route.fulfill({ json: { symbol: "BTCUSDT", intervalHours: opts.fundingIntervalHours ?? 8 } }),
  );
  await page.route("**/api/backtest/signals*", (route) => route.fulfill({ json: opts.signalHistory ?? { impulse5m: null, breakout15m: null } }));
  await page.route("**/api/margin-tiers*", (route) =>
    route.fulfill({ json: { tiers: [{ maxNotional: 1_000_000, rate: 0.01, maxLeverage: 75 }] } }),
  );
  // the page asks for the stored liquidations at every (re)connection of `/api/stream`: none unless a test routes its own
  await page.route("**/api/liquidations*", (route) => route.fulfill({ json: { minutes: [] } }));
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
