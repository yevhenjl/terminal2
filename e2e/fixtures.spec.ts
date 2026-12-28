import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { parseRecording } from "../lib/fixtures/recording";
import { prepareDevServer, startDevServer, stopDevServer } from "./support/dev-server";

// No mocks in this file: the dev server runs with FIXTURES=1 (see playwright.config.ts), so /api/*
// and the kline stream are answered by the recording in fixtures/recording.jsonl.
const recording = parseRecording(readFileSync("fixtures/recording.jsonl", "utf8"));
// The header price is the last aggTrade, until the first trade the last kline close; it prints the
// number, not Binance's fixed-decimals text ("45300.50" -> "45300.5")
const num = (text: unknown) => String(Number(text));
const recordedPrices = new Set<string>();
for (const e of recording.ws) {
  const data = e.data as { p?: string; k?: { c: string } };
  if (e.stream === "btcusdt@aggTrade" && data.p) recordedPrices.add(num(data.p));
  if (e.stream === "btcusdt@kline_5m" && data.k) recordedPrices.add(num(data.k.c));
}

test("the chart shows the recorded history and follows the replayed live stream", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("connection")).toHaveText(/Связь есть/);
  await expect(page.getByTestId("candle-chart").locator("canvas").first()).toBeVisible();
  await expect(page.getByTestId("clock-warning")).toHaveCount(0);

  // the header price starts from the recorded history and then moves with the replayed stream
  const price = page.getByTestId("last-price");
  await expect(price).toHaveText(/^\d+(\.\d+)?$/);
  const initial = await price.innerText();
  await expect.poll(async () => price.innerText(), { timeout: 20_000 }).not.toBe(initial);
  expect(recordedPrices.has(await price.innerText())).toBe(true);
});

// FIXTURES=1 must keep the browser off the network: nothing but our own origin is contacted
test("the asset list is filled from the recorded whole-market feed", async ({ page }) => {
  await page.goto("/");
  const rows = page.getByTestId("asset-row");
  await expect(rows.first()).toBeVisible();
  const symbols = await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.symbol));
  expect(symbols).toEqual(expect.arrayContaining(["BTCUSDT", "ETHUSDT"]));
});

test("the app runs from fixtures without any external request", async ({ page, baseURL }) => {
  const external: string[] = [];
  const isOwn = (url: string) => new URL(url).host === new URL(baseURL!).host; // http and ws alike
  page.on("request", (request) => {
    if (!isOwn(request.url())) external.push(request.url());
  });
  page.on("websocket", (ws) => {
    if (!isOwn(ws.url())) external.push(ws.url());
  });
  await page.route((url) => !isOwn(url.href), (route) => route.abort());

  await page.goto("/");
  await expect(page.getByTestId("connection")).toHaveText(/Связь есть/);
  await expect(page.getByTestId("last-price")).toHaveText(/^\d+(\.\d+)?$/);

  expect(external).toEqual([]);
});

test("the replay endpoint needs a stream name", async ({ request }) => {
  expect((await request.get("/api/fixtures/stream")).status()).toBe(400);
});

test("the BTC context strip follows the recorded whole-market feed once a second", async ({ page }) => {
  test.setTimeout(180_000);
  // A server of its own: the feed is played once, from the server's start, and lasts 93 s at ×20. On the common server it
  // is over by the time this test comes, depending on how long the tests before it took.
  const setup = await prepareDevServer();
  const server = await startDevServer(setup);
  try {
    await stripFollowsFeed(page, setup.origin);
  } finally {
    await stopDevServer(server);
    setup.cleanup();
  }
});

async function stripFollowsFeed(page: Page, origin: string) {
  await page.goto(origin);
  const price = page.getByTestId("context-BTCUSDT").getByTestId("context-price");
  await expect(price).toHaveText(/^\d+(\.\d+)?$/);
  // every change of the shown price over 6 s
  const changes = await price.evaluate((el) => new Promise<number>((resolve) => {
    let count = 0;
    new MutationObserver(() => count++).observe(el, { childList: true, characterData: true, subtree: true });
    setTimeout(() => resolve(count), 6_000);
  }));
  expect(changes).toBeGreaterThanOrEqual(3);
  // The server publishes once a second, so 6 s have room for 7, and for one more: the snapshot of the stream that replaces the price of
  // `/api/symbols`, or an update that was late. Their number is held and not the time between two: the snapshot comes at any moment of
  // the second, and a busy page shows one update late and the next in time
  expect(changes).toBeLessThanOrEqual(8);
}

test("the tape threshold follows the recorded turnover, and the tape holds every recorded print above it", async ({ page }) => {
  // 0.1 × the average 1m turnover of the last 12 closed 5m candles of the recorded history (PRD §8)
  const klines = recording.rest.find((r) => r.path === "/fapi/v1/klines" && r.params.interval === "5m")!.body as string[][];
  const qvPerMin = klines.slice(-13, -1).reduce((s, k) => s + Number(k[7]), 0) / 60;
  const threshold = Math.max(10_000, 0.1 * qvPerMin);
  // the largest merged run of the recording, by the same rule
  let largest = 0;
  let run: { side: boolean; t: number; usdt: number } | null = null;
  for (const e of recording.ws) {
    if (e.stream !== "btcusdt@aggTrade") continue;
    const d = e.data as { p: string; q: string; T: number; m: boolean };
    const usdt = Number(d.p) * Number(d.q);
    if (run && run.side === d.m && d.T >= run.t && d.T - run.t <= 100) run.usdt += usdt;
    else run = { side: d.m, t: d.T, usdt };
    largest = Math.max(largest, run.usdt);
  }

  await page.goto("/");
  await expect(page.getByTestId("candle-chart")).toHaveAttribute("data-source", "network");
  const shown = page.getByTestId("trade-tape-threshold");
  await expect.poll(async () => Number(await shown.getAttribute("data-threshold"))).toBeGreaterThan(10_000);
  expect(Math.abs(Number(await shown.getAttribute("data-threshold")) / threshold - 1)).toBeLessThan(0.02);
  // BTC's hour is heavy: no print of the recording reaches its threshold, so the tape stays empty
  expect(largest).toBeLessThan(threshold);
  await page.waitForTimeout(3_000);
  await expect(page.getByTestId("tape-row")).toHaveCount(0);
});
