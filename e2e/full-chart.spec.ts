import { expect, test } from "@playwright/test";
import { makeCandles, mockBackend, type Backend } from "./support/backend";
import { currentTf, pickTf } from "./support/tf";

// Dev mode mounts effects twice, so the first timeframe is requested twice: drop consecutive repeats
const initialPages = (backend: Backend) =>
  backend.klinesRequests.filter((r, i, all) => r.endTime === undefined && (i === 0 || all[i - 1].tf !== r.tf));

const chart = (page: import("@playwright/test").Page) => page.getByTestId("candle-chart");
const loaded = (page: import("@playwright/test").Page, key: string) =>
  expect(chart(page)).toHaveAttribute("data-key", key);

test("hotkeys 1-5 and the menu switch the timeframe on the existing socket (UNSUBSCRIBE / SUBSCRIBE), in under a second", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect(currentTf(page)).toHaveText("5m");

  const before = backend.messages.length;
  await page.keyboard.press("3");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|15m", { timeout: 1000 });
  await expect(currentTf(page)).toHaveText("15m");

  await pickTf(page, "1h");
  await loaded(page, "BTCUSDT|1h");
  await page.keyboard.press("5");
  await loaded(page, "BTCUSDT|4h");
  await page.keyboard.press("1");
  await loaded(page, "BTCUSDT|1m");

  const sent = backend.messages.slice(before);
  expect(sent).toContainEqual({ method: "UNSUBSCRIBE", params: ["btcusdt@kline_5m"] });
  expect(sent).toContainEqual({ method: "SUBSCRIBE", params: ["btcusdt@kline_15m"] });
  expect(sent).toContainEqual({ method: "SUBSCRIBE", params: ["btcusdt@kline_1m"] });
  expect(backend.sockets()).toBe(1);
  expect(initialPages(backend).map((r) => r.tf)).toEqual(["5m", "15m", "1h", "4h", "1m"]);
});

test("switching back within 60 s shows the cached candles in under 200 ms, before the network answers", async ({ page }) => {
  // Every request after the first two answers only after 2.5 s, so only the cache can be that fast
  const backend = await mockBackend(page, { klinesDelayMs: (_tf, n) => (n > 2 ? 2500 : 0) });
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await page.keyboard.press("3");
  await loaded(page, "BTCUSDT|15m");

  await page.keyboard.press("2");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m", { timeout: 200 });
  await expect(chart(page)).toHaveAttribute("data-source", "cache", { timeout: 200 });
  await expect(chart(page)).toHaveAttribute("data-bars", "300", { timeout: 200 });
  // the fresh data still arrives afterwards and replaces the cached series
  await expect(chart(page)).toHaveAttribute("data-source", "network", { timeout: 6000 });
  expect(initialPages(backend).map((r) => r.tf)).toEqual(["5m", "15m", "5m"]);
});

test("the price line follows aggTrade and counts down to the candle close; the candle follows kline", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect.poll(() => backend.messages.some((m) => m.params.includes("btcusdt@aggTrade"))).toBe(true);

  backend.push({ e: "aggTrade", E: Date.now(), a: 1, s: "BTCUSDT", p: "45123.40", q: "0.5", f: 1, l: 1, T: Date.now(), m: false });
  await expect(page.getByTestId("last-price")).toHaveText("45123.4");
  await expect(chart(page)).toHaveAttribute("data-price-line", "45123.4");
  await expect(chart(page)).toHaveAttribute("data-countdown", /^0[0-4]:\d\d$/);

  const first = await chart(page).getAttribute("data-countdown");
  await expect.poll(() => chart(page).getAttribute("data-countdown"), { timeout: 3000 }).not.toBe(first);
});

test("the header shows funding normalised to 8 h with a timer to the next charge", async ({ page }) => {
  const backend = await mockBackend(page, { fundingIntervalHours: 4 });
  await page.goto("/");
  await expect.poll(() => backend.messages.some((m) => m.params.includes("btcusdt@markPrice@1s"))).toBe(true);

  backend.push({
    e: "markPriceUpdate", E: Date.now(), s: "BTCUSDT", p: "45008.09402174", i: "45019.10", P: "45232.40",
    r: "0.00010000", T: Date.now() + 2 * 3_600_000,
  });
  backend.push({ e: "24hrTicker", E: Date.now(), s: "BTCUSDT", p: "-120.5", P: "-1.234", c: "45010.20" });

  await expect(page.getByTestId("mark-price")).toHaveText("45008.1"); // rounded to the tick, 0.10
  // 0.01% per 4 h is 0.02% per 8 h
  await expect(page.getByTestId("funding")).toHaveText("+0.0200%");
  await expect(page.getByTestId("funding-timer")).toHaveText(/^0(1:5\d|2:00):\d\d$/);
  await expect(page.getByTestId("change-24h")).toHaveText("-1.23%");
});

test("scrolling left loads 500 older candles, without duplicates", async ({ page }) => {
  // 300 bars: the default zoom starts at bar 150, clear of the 50-bar trigger. With 200 it started exactly on it, and
  // the pane growing by a few px once the price axis took its final width (tickSize, the book strip's room) moved the
  // first visible bar under 50 and loaded a page before any scroll
  const backend = await mockBackend(page, { initialBars: 300 });
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-bars", "300");
  expect(backend.klinesRequests.filter((r) => r.endTime !== undefined)).toHaveLength(0);

  const box = await chart(page).boundingBox();
  if (!box) throw new Error("chart has no box");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 100, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 100, y, { steps: 10 });
  await page.mouse.up();

  await expect(chart(page)).toHaveAttribute("data-bars", "800");
  const olderPages = backend.klinesRequests.filter((r) => r.endTime !== undefined);
  expect(olderPages).toHaveLength(1);
  const older = olderPages[0];
  const newest = makeCandles("5m", 300);
  expect(older.limit).toBe(500);
  expect(older.endTime).toBe(newest[0].t - 1);
});

test("the timeframe menu lies over the chart, is whole at 1440 px, and its arrows do not switch the symbol", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockBackend(page, { assets: true });
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await currentTf(page).click();
  await expect(page.getByTestId("tf-menu")).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("tf-5m")).toBeFocused();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("tf-4h")).toBeFocused();
  await expect(page.getByTestId("symbol")).toHaveText("BTCUSDT");
  await page.keyboard.press("Enter");
  await loaded(page, "BTCUSDT|4h");
  await expect(page.getByTestId("tf-menu")).toHaveCount(0);

  await currentTf(page).click();
  await chart(page).click({ position: { x: 500, y: 300 } });
  await expect(page.getByTestId("tf-menu")).toHaveCount(0);
});
