import { expect, test, type Page } from "@playwright/test";
import rest from "../fixtures/binance/klines-BTCUSDT-5m.json";
import { parseKlineRows } from "../lib/exchange/binance/klines";
import { mockPublicSocket } from "./support/public-socket";
import { forceRealWebSocket } from "./support/real-websocket";
import { mockSettings } from "./support/settings";

const SYMBOLS = [
  { symbol: "BTCUSDT", tickSize: "0.10", turnover: 9e9, last: 100000.5, c24: 1.2 },
  { symbol: "ETHUSDT", tickSize: "0.01", turnover: 5e9, last: 3500.25, c24: -2.5 },
  { symbol: "SOLUSDT", tickSize: "0.01", turnover: 1.2e9, last: 180.1, c24: 8 },
  { symbol: "WSOLUSDT", tickSize: "0.01", turnover: 5e7, last: 1.5, c24: 0.1 },
  { symbol: "DOGEUSDT", tickSize: "0.00001", turnover: 2e6, last: 0.1, c24: 3 },
];

const rowOf = (s: (typeof SYMBOLS)[number], n: number) => ({
  symbol: s.symbol,
  last: s.symbol === "BTCUSDT" ? s.last + n : s.last,
  change5mPct: s.symbol === "SOLUSDT" ? 5.5 : null,
  change24hPct: s.c24,
  quoteVolume24h: s.turnover,
});

// Everything the page talks to is replaced: our /api, the SSE stream and the Binance kline socket.
// The SSE mock answers each connection with a snapshot and asks the browser to reconnect after 300 ms
// (`retry:`), and the BTC price grows with every connection: that is the «live update».
async function mockBackend(page: Page, opts: { symbols?: unknown; streamFails?: boolean; streamRows?: unknown[] } = {}) {
  await forceRealWebSocket(page);
  await mockPublicSocket(page);
  const candles = parseKlineRows(rest.rows, rest.fetchedAt);
  const klineSymbols: string[] = [];
  await mockSettings(page);
  await page.route("**/api/klines*", (route) => {
    klineSymbols.push(new URL(route.request().url()).searchParams.get("symbol") ?? "");
    return route.fulfill({ json: { candles } });
  });
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({
      json: opts.symbols ?? {
        symbols: SYMBOLS.map((s) => ({ symbol: s.symbol, tickSize: s.tickSize, pricePrecision: 2 })),
        tickers: [],
      },
    }),
  );
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { rest: { status: "ok", retryAfterSec: 0, resumeAt: null }, clock: { offsetMs: 1, warning: false }, warnings: [] } }),
  );
  await page.route("**/api/time", (route) => route.fulfill({ json: { exchangeTime: Date.now() } }));
  let connections = 0;
  await page.route("**/api/stream", (route) => {
    if (opts.streamFails) return route.fulfill({ status: 500, body: "down" });
    const n = connections++;
    const body = `retry: 300\nevent: snapshot\ndata: ${JSON.stringify({ ts: Date.now(), tickers: opts.streamRows ?? SYMBOLS.map((s) => rowOf(s, n)) })}\n\n`;
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  const subscribed: string[] = [];
  await page.routeWebSocket(/fstream\.binance\.com\/market\/ws$/, (ws) => {
    ws.onMessage((raw) => {
      const { method, params, id } = JSON.parse(String(raw)) as { method: string; params?: string[]; id: number };
      if (method === "SUBSCRIBE") subscribed.push(...(params ?? []));
      ws.send(JSON.stringify({ result: null, id }));
    });
  });
  return { klineSymbols, subscribed };
}

const rowsText = (page: Page) => page.getByTestId("asset-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.symbol));

test("the right column lists assets by 24h turnover with price, 5m %, 24h % and turnover", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  // DOGE (2M) is below the default 10M liquidity filter
  await expect.poll(() => rowsText(page)).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT", "WSOLUSDT"]);
  const sol = page.locator('[data-symbol="SOLUSDT"]');
  await expect(sol).toContainText("SOL");
  await expect(sol).toContainText("180.10");
  await expect(sol).toContainText("+5.50%");
  await expect(sol).toContainText("+8.00%");
  await expect(sol).toContainText("1.2B");
  await expect(page.locator('[data-symbol="ETHUSDT"]')).toContainText("-2.50%");
  await expect(page.locator('[data-symbol="WSOLUSDT"]')).toContainText("50M");
});

test("a price change flashes the price cell for 300 ms", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  const price = page.locator('[data-symbol="BTCUSDT"]').getByTestId("asset-price");
  await expect(price).toHaveClass(/flash-up/); // the next connection brings a higher price
  await expect(price).toHaveCSS("animation-duration", "0.3s");
});

test("click opens the symbol on the chart and marks it active", async ({ page }) => {
  const { klineSymbols } = await mockBackend(page);
  await page.goto("/");
  await page.locator('[data-symbol="ETHUSDT"]').click();
  await expect(page.getByTestId("symbol")).toHaveText("ETHUSDT");
  await expect(page.locator('[data-symbol="ETHUSDT"]')).toHaveAttribute("aria-current", "true");
  await expect.poll(() => klineSymbols).toContain("ETHUSDT");
});

test("a symbol with a non-Latin name is found, opened and streamed like any other", async ({ page }) => {
  const lobster = { symbol: "龙虾USDT", tickSize: "0.000001", turnover: 8e7, last: 0.0234, c24: 4 };
  const { klineSymbols, subscribed } = await mockBackend(page, {
    symbols: { symbols: [...SYMBOLS, lobster].map((s) => ({ symbol: s.symbol, tickSize: s.tickSize, pricePrecision: 2 })), tickers: [] },
    streamRows: [...SYMBOLS, lobster].map((s) => rowOf(s, 0)),
  });
  await page.goto("/");
  await page.getByRole("searchbox", { name: "Поиск" }).fill("龙");
  await expect.poll(() => rowsText(page)).toEqual(["龙虾USDT"]);
  await page.locator('[data-symbol="龙虾USDT"]').click();
  await expect(page.getByTestId("symbol")).toHaveText("龙虾USDT");
  await expect.poll(() => klineSymbols).toContain("龙虾USDT");
  await expect.poll(() => subscribed).toContain("龙虾usdt@kline_5m");
});

test("search: «иес» finds BTC and Enter opens it; / focuses the box", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator('[data-symbol="ETHUSDT"]').click();
  await expect(page.getByTestId("symbol")).toHaveText("ETHUSDT");

  await page.getByTestId("symbol").click(); // focus somewhere neutral
  await page.keyboard.press("/");
  await expect(page.getByRole("searchbox", { name: "Поиск" })).toBeFocused();
  await page.keyboard.type("иес");
  await expect.poll(() => rowsText(page)).toEqual(["BTCUSDT"]);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("symbol")).toHaveText("BTCUSDT");
});

test("search puts prefix matches first: «sol» shows SOL before WSOL", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.getByRole("searchbox", { name: "Поиск" }).fill("sol");
  await expect.poll(() => rowsText(page)).toEqual(["SOLUSDT", "WSOLUSDT"]);
});

test("↑ and ↓ walk through the assets", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await expect.poll(() => rowsText(page)).toHaveLength(4);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("symbol")).toHaveText("ETHUSDT");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("symbol")).toHaveText("SOLUSDT");
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("symbol")).toHaveText("ETHUSDT");
});

test("header click sorts; the liquidity filter can be lowered", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await expect.poll(() => rowsText(page)).toHaveLength(4);
  await page.getByRole("button", { name: /24ч/ }).click();
  await expect.poll(() => rowsText(page)).toEqual(["SOLUSDT", "BTCUSDT", "WSOLUSDT", "ETHUSDT"]);
  await page.getByRole("button", { name: /Тикер/ }).click();
  await expect.poll(() => rowsText(page)).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT", "WSOLUSDT"]);
  await page.getByRole("spinbutton", { name: "Минимальный оборот, млн USDT" }).fill("1");
  await expect.poll(() => rowsText(page)).toHaveLength(5);
});

test("500 symbols: only the visible rows are in the DOM, and the list scrolls to the end", async ({ page }) => {
  const many = Array.from({ length: 500 }, (_, i) => ({ symbol: `C${String(i).padStart(3, "0")}USDT`, tickSize: "0.01", pricePrecision: 2 }));
  const streamRows = many.map((s, i) => ({ symbol: s.symbol, last: 1 + i, change5mPct: null, change24hPct: 0, quoteVolume24h: 1e9 - i }));
  await mockBackend(page, { symbols: { symbols: many, tickers: [] }, streamRows });
  await page.goto("/");
  await expect.poll(async () => (await rowsText(page)).length).toBeGreaterThan(5);
  expect((await rowsText(page)).length).toBeLessThan(60);
  await page.getByTestId("asset-scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(page.locator('[data-symbol="C499USDT"]')).toBeVisible();
});

test("a dead stream is said out loud once the list has numbers", async ({ page }) => {
  await mockBackend(page, { streamFails: true });
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: [{ symbol: "BTCUSDT", tickSize: "0.10", pricePrecision: 2 }], tickers: [{ symbol: "BTCUSDT", last: 1, change24hPct: 0, quoteVolume24h: 9e9 }] } }),
  );
  await page.goto("/");
  await expect(page.getByTestId("asset-offline")).toBeVisible();
  await expect(page.locator('[data-symbol="BTCUSDT"]')).toBeVisible(); // start-up numbers still show
});

test("a price of nine characters stays in its column", async ({ page }) => {
  const symbols = [
    { symbol: "1000PEPEUSDT", tickSize: "0.0000001", pricePrecision: 7, last: 0.0123456 },
    { symbol: "BTCUSDT", tickSize: "0.10", pricePrecision: 2, last: 104567.8 },
    { symbol: "SOLUSDT", tickSize: "0.0100", pricePrecision: 4, last: 1180.12 },
  ];
  await mockBackend(page, {
    symbols: { symbols, tickers: [] },
    streamRows: symbols.map((s, i) => ({ symbol: s.symbol, last: s.last, change5mPct: -12.34, change24hPct: 153.3, quoteVolume24h: 411e6 - i })),
  });
  await page.goto("/");
  const prices = page.getByTestId("asset-price");
  await expect(prices).toHaveText(["0.0123456", "104567.8", "1180.12"]);
  expect(await prices.evaluateAll((all) => all.map((el) => el.scrollWidth <= el.clientWidth))).toEqual([true, true, true]);
});
