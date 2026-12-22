import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import rest from "../fixtures/binance/klines-BTCUSDT-5m.json";
import stream from "../fixtures/binance/kline-stream-BTCUSDT-5m.json";
import { mockPublicSocket } from "./support/public-socket";
import { forceRealWebSocket } from "./support/real-websocket";
import { parseKlineRows } from "../lib/exchange/binance/klines";
import { mockSettings } from "./support/settings";

const health = (over: object = {}) => ({
  rest: { status: "ok", retryAfterSec: 0, resumeAt: null },
  clock: { offsetMs: 12, warning: false },
  warnings: [],
  ...over,
});

// Connection-behaviour tests (drops, silence, bans) need to script the exchange: they replace our
// own /api and the Binance /market socket with small recorded samples (fixtures/binance). The dev
// server runs with FIXTURES=1, so the page is told to use a real WebSocket for these tests; the
// full replay path is covered by fixtures.spec.ts.
async function mockBackend(page: Page, onSocket: (ws: WebSocketRoute, n: number) => void) {
  await forceRealWebSocket(page);
  await mockPublicSocket(page);
  const candles = parseKlineRows(rest.rows, rest.fetchedAt);
  await mockSettings(page);
  await page.route("**/api/klines*", (route) => route.fulfill({ json: { candles } }));
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: [{ symbol: "BTCUSDT", tickSize: "0.10", pricePrecision: 2 }] } }),
  );
  await page.route("**/api/health", (route) => route.fulfill({ json: health() }));
  await page.route("**/api/time", (route) => route.fulfill({ json: { exchangeTime: Date.now() } }));
  let subscribed = 0; // counts SUBSCRIBEs, not sockets: React strict mode may open and drop one in dev
  // The manager connects to /market/ws and SUBSCRIBEs; like Binance, answer with an ack and then data
  await page.routeWebSocket(/fstream\.binance\.com\/market\/ws$/, (ws) => {
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw)) as { method: string; id: number };
      ws.send(JSON.stringify({ result: null, id: msg.id }));
      if (msg.method === "SUBSCRIBE") onSocket(ws, ++subscribed);
    });
  });
}

const sendFixtureEvents = (ws: WebSocketRoute) => {
  for (const event of stream.events) ws.send(JSON.stringify(event));
};

test("layout zones from PRD §4 are present", async ({ page }) => {
  await mockBackend(page, sendFixtureEvents);
  await page.goto("/");
  await expect(page.getByTestId("symbol")).toBeVisible(); // the layout is replaced once the server settings have loaded

  const top = page.getByTestId("top-bar");
  await expect(top).toBeVisible();
  expect((await top.boundingBox())?.height).toBe(48);

  await expect(page.getByTestId("main-chart")).toBeVisible();

  const right = page.getByTestId("right-column");
  await expect(right).toBeVisible();
  expect((await right.boundingBox())?.width).toBe(320);

  // one page without scrolling
  const scroll = await page.evaluate(() => ({
    h: document.documentElement.scrollHeight, ih: window.innerHeight,
  }));
  expect(scroll.h).toBeLessThanOrEqual(scroll.ih);
});

test("the chart renders history and the live last candle", async ({ page }) => {
  await mockBackend(page, sendFixtureEvents);
  await page.goto("/");
  await expect(page.getByTestId("connection")).toHaveText(/Связь есть/);
  await expect(page.getByTestId("candle-chart").locator("canvas").first()).toBeVisible();
  // the last close of the fixture stream is the header price
  const lastClose = Number(stream.events.at(-1)?.k.c);
  await expect(page.getByTestId("last-price")).toHaveText(String(lastClose));
  // lightweight-charts keeps its attribution logo
  await expect(page.getByTestId("candle-chart").locator('a[href*="tradingview.com"]')).toHaveCount(1);
  await expect(page.getByTestId("stale-frame")).toHaveCount(0);
});

test("a dropped connection turns the indicator yellow, then the chart reconnects on its own", async ({ page }) => {
  await mockBackend(page, (ws, n) => {
    sendFixtureEvents(ws);
    if (n === 1) setTimeout(() => void ws.close(), 300); // Binance cuts the first connection
  });
  await page.goto("/");
  await expect(page.getByTestId("connection")).toHaveText(/переподключение/);
  await expect(page.getByTestId("connection")).toHaveText(/Связь есть/, { timeout: 10_000 });
  await expect(page.getByTestId("candle-chart").locator("canvas").first()).toBeVisible();
});

test("5 s without data puts a yellow «данные устарели» frame on the chart", async ({ page }) => {
  await mockBackend(page, sendFixtureEvents); // sends once, then goes quiet
  await page.goto("/");
  await expect(page.getByTestId("connection")).toHaveText(/Связь есть/);
  await expect(page.getByTestId("stale-frame")).toHaveCount(0);
  await expect(page.getByTestId("stale-frame")).toContainText("данные устарели", { timeout: 12_000 });
});

test("an IP ban shows the red banner; a clock offset above 1 s shows a warning", async ({ page }) => {
  await mockBackend(page, sendFixtureEvents);
  await page.route("**/api/health", (route) =>
    route.fulfill({
      json: health({ rest: { status: "banned", retryAfterSec: 600, resumeAt: Date.now() + 600_000 }, clock: { offsetMs: 2500, warning: true } }),
    }),
  );
  await page.goto("/");
  await expect(page.getByTestId("rest-banner")).toContainText("Binance заблокировал IP");
  await expect(page.getByTestId("clock-warning")).toContainText("2.5");
});
