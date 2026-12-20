import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { parseRecording } from "../lib/fixtures/recording";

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
  await page.goto("/");
  const price = page.getByTestId("context-BTCUSDT").getByTestId("context-price");
  await expect(price).toHaveText(/^\d+(\.\d+)?$/);
  // every change of the shown price over 6 s, with the time it came
  const changes = await price.evaluate((el) => new Promise<number[]>((resolve) => {
    const at: number[] = [];
    new MutationObserver(() => at.push(performance.now())).observe(el, { childList: true, characterData: true, subtree: true });
    setTimeout(() => resolve(at), 6_000);
  }));
  expect(changes.length).toBeGreaterThanOrEqual(3);
  // the server publishes once a second: no two updates come much closer than that
  const gaps = changes.slice(1).map((t, i) => t - changes[i]);
  expect(Math.min(...gaps)).toBeGreaterThan(700);
});
