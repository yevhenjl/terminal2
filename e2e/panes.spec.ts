import { expect, test, type Page } from "@playwright/test";
import { makeCandles, mockBackend } from "./support/backend";

const chart = (page: Page) => page.getByTestId("candle-chart");
const loaded = (page: Page, key: string) => expect(chart(page)).toHaveAttribute("data-key", key);

test("volume pane: USDT by default with SMA20, switchable to coins", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");

  // the synthetic candles carry 450 000 USDT and 10 coins each
  await expect(chart(page)).toHaveAttribute("data-volume-bars", "300");
  await expect(chart(page)).toHaveAttribute("data-volume-unit", "usdt");
  await expect(page.getByTestId("volume-value")).toHaveText("450.00K");
  await expect(page.getByTestId("volume-sma")).toHaveText("450.00K");

  await page.getByTestId("volume-unit-coins").click();
  await expect(chart(page)).toHaveAttribute("data-volume-unit", "coins");
  await expect(page.getByTestId("volume-value")).toHaveText("10");
  await expect(page.getByTestId("volume-unit-coins")).toHaveAttribute("aria-pressed", "true");
});

test("volume of the forming candle follows kline events", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect.poll(() => backend.messages.some((m) => m.params.includes("btcusdt@kline_5m"))).toBe(true);

  const forming = makeCandles("5m", 1)[0];
  backend.push({
    e: "kline", E: Date.now(), s: "BTCUSDT",
    k: {
      t: forming.t, T: forming.t + 299_999, s: "BTCUSDT", i: "5m", o: "45000", c: "45010", h: "45030", l: "44970",
      v: "20", n: 500, x: false, q: "900000", V: "9", Q: "400000", B: "0", f: 1, L: 2,
    },
  });
  await expect(page.getByTestId("volume-value")).toHaveText("900.00K");
  await expect(chart(page)).toHaveAttribute("data-volume-last", "900000");
});

test("OI pane: legend with current OI and the change over 1, 3 and 12 candles; coins toggle", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");

  await expect(chart(page)).toHaveAttribute("data-oi-points", /^30[0-9]$/);
  expect(backend.oiRequests[0]).toEqual({ tf: "5m", source: "sum" });
  await expect(page.getByTestId("oi-value")).toHaveText(/^\d+\.\d\d[MB]$/);
  for (const n of [1, 3, 12]) await expect(page.getByTestId(`oi-delta-${n}`)).toHaveText(/^[+-]?\d+\.\d\d%$/);

  await page.getByTestId("oi-unit-coins").click();
  await expect(page.getByTestId("oi-value")).toHaveText(/^22\.\d\dK$/);
});

test("OI source: «Сумма Binance + Bybit» by default, switchable to Binance alone", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect(page.getByTestId("oi-source-sum")).toHaveAttribute("aria-pressed", "true");
  await expect(chart(page)).toHaveAttribute("data-oi-points", /^30[0-9]$/);

  await page.getByTestId("oi-source-binance").click();
  await expect(page.getByTestId("oi-source-binance")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => backend.oiRequests.at(-1)).toEqual({ tf: "5m" });
  await expect(chart(page)).toHaveAttribute("data-oi-points", /^30[0-9]$/);
});

test("Bybit unreachable: the sum says «нет данных», Binance alone still works", async ({ page }) => {
  await mockBackend(page, { bybit: "unavailable" });
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect(page.getByTestId("oi-no-data")).toBeVisible();
  await expect(chart(page)).toHaveAttribute("data-oi-points", "0");

  await page.getByTestId("oi-source-binance").click();
  await expect(chart(page)).toHaveAttribute("data-oi-points", /^30[0-9]$/);
  await expect(page.getByTestId("oi-no-data")).toHaveCount(0);
});

test("a symbol without a Bybit contract: the sum is Binance's OI, marked «нет на Bybit»", async ({ page }) => {
  await mockBackend(page, { bybit: "absent" });
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect(page.getByTestId("oi-bybit-absent")).toBeVisible();
  await expect(chart(page)).toHaveAttribute("data-oi-points", /^30[0-9]$/);
});

test("the last OI point is refreshed at least every 10 s, on the forming candle", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-oi-points", /.+/);

  await page.getByTestId("oi-unit-coins").click();
  const forming = makeCandles("5m", 1)[0].t;
  const lastValue = () => chart(page).getAttribute("data-oi-last");
  await expect.poll(lastValue, { timeout: 5000 }).toMatch(/^220\d\d$/);
  const first = await lastValue();
  await expect.poll(lastValue, { timeout: 12_000 }).not.toBe(first);

  // the live point sits on the forming candle, and each request came about 10 s after the previous one
  const at = backend.oiLiveAt.slice(-3);
  for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeLessThan(11_000);
  expect(Number(await chart(page).getAttribute("data-oi-last-time"))).toBeGreaterThanOrEqual(forming);
});

test("scrolling left loads older OI by endTime; beyond the data the pane says «нет данных»", async ({ page }) => {
  // 200 candles but only 120 OI points on the first page, 150 in all
  const backend = await mockBackend(page, { initialBars: 200, oiFirstPage: 120, oiDepth: 150 });
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");

  await expect(page.getByTestId("oi-no-data")).toBeVisible();
  const older = backend.oiRequests.filter((r) => r.endTime !== undefined);
  expect(older.length).toBeGreaterThanOrEqual(2);
  // the first older page ends right before the oldest point of the first page
  expect(older[0].endTime).toBe(makeCandles("5m", 1)[0].t - 120 * 300_000);
  await expect(chart(page)).toHaveAttribute("data-oi-points", /^15[0-9]$/);
  // the request count settles: no request storm at the edge of the data
  const settled = backend.oiRequests.length;
  await page.waitForTimeout(1500);
  expect(backend.oiRequests.length).toBe(settled);
});

test("the 1m chart asks for the OI of the 5m series", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await page.keyboard.press("1");
  await loaded(page, "BTCUSDT|1m");
  await expect.poll(() => backend.oiRequests.some((r) => r.tf === "1m")).toBe(true);
  await expect(chart(page)).toHaveAttribute("data-oi-points", /^30[0-9]$/);
});

test("pane heights can be dragged by the separators", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  // the attribute appears once the panes exist: read «not there yet» as no heights, so the poll can retry
  const heights = async () => ((await chart(page).getAttribute("data-pane-heights")) ?? "").split(",").filter(Boolean).map(Number);
  await expect.poll(async () => (await heights()).length, { timeout: 5000 }).toBe(3);
  const before = await heights();
  expect(before.every((h) => h > 20)).toBe(true);
  // the volume pane (a fifth of the chart by default) is taller than a sliver
  expect(before[0]).toBeGreaterThan(before[1]);

  const box = await chart(page).boundingBox();
  if (!box) throw new Error("chart has no box");
  const separatorY = box.y + before[0] + 1;
  await page.mouse.move(box.x + 200, separatorY);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, separatorY - 80, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await heights())[1], { timeout: 3000 }).toBeGreaterThan(before[1] + 40);
  await expect.poll(async () => (await heights())[0]).toBeLessThan(before[0] - 40);
});

test("volume pane modes: «Дельта» is 2·takerBuyQuote − quoteVolume, «CVD» sums it from the first visible candle", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect(page.getByTestId("volume-mode-volume")).toHaveAttribute("aria-pressed", "true");

  // synthetic candles: quote volume 450 000, taker buys 200 000 → Δ = −50 000 on every candle
  await page.getByTestId("volume-mode-delta").click();
  await expect(chart(page)).toHaveAttribute("data-volume-mode", "delta");
  await expect(page.getByTestId("volume-value")).toHaveText("-50.00K");
  await expect(page.getByTestId("volume-sma")).toHaveCount(0);
  await expect(page.getByTestId("volume-unit")).toHaveCount(0);

  await page.getByTestId("volume-mode-cvd").click();
  await expect(chart(page)).toHaveAttribute("data-volume-mode", "cvd");
  await expect(page.getByTestId("cvd-anchor")).toHaveText("от первой видимой");
  const expectCvdFromFirstVisible = async () => {
    const from = Number(await chart(page).getAttribute("data-cvd-from"));
    const bars = Number(await chart(page).getAttribute("data-volume-bars"));
    expect(from).toBeGreaterThan(0);
    expect(Number(await chart(page).getAttribute("data-volume-last"))).toBe(-50_000 * (bars - from));
    return from;
  };
  let before = 0;
  await expect(async () => { before = await expectCvdFromFirstVisible(); }).toPass();

  // drag the chart to the right: earlier candles come into view, so i₀ moves left and the sum grows
  const box = (await chart(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3, { steps: 10 });
  await page.mouse.up();
  await expect(async () => {
    const after = await expectCvdFromFirstVisible();
    expect(after).toBeLessThan(before);
  }).toPass();
});

test("CVD from 00:00 UTC (setting): the sum starts with the first candle of the UTC day", async ({ page }) => {
  await mockBackend(page, { settings: { cvdAnchor: "utcDay" } });
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await page.getByTestId("volume-mode-cvd").click();
  await expect(page.getByTestId("cvd-anchor")).toHaveText("с 00:00 UTC");
  await expect(chart(page)).toHaveAttribute("data-cvd-from", "");
  await expect(async () => {
    const step = 300_000;
    // the newest candle the page holds, not the test's clock: no kline arrives after the mock's history
    const lastOpen = Number(await chart(page).getAttribute("data-last-t"));
    expect(lastOpen).toBeGreaterThan(0);
    const dayStart = Math.floor(lastOpen / 86_400_000) * 86_400_000;
    const today = Math.min(300, (lastOpen - dayStart) / step + 1);
    expect(Number(await chart(page).getAttribute("data-volume-last"))).toBe(-50_000 * today);
  }).toPass();
});

test("the gear switches the CVD start and saves it on the server", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await page.getByTestId("volume-mode-cvd").click();
  await expect(page.getByTestId("cvd-anchor")).toHaveText("от первой видимой");
  await page.getByRole("button", { name: /настройки/i }).click();
  await page.getByLabel("CVD: начало отсчёта").selectOption("utcDay");
  await expect(page.getByTestId("cvd-anchor")).toHaveText("с 00:00 UTC");
  await expect.poll(() => backend.settingsPuts).toContainEqual({ cvdAnchor: "utcDay" });
});

test("delta cross-check: a candle seen whole on @aggTrade matches its kline delta", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await loaded(page, "BTCUSDT|5m");
  await expect.poll(() => backend.messages.some((m) => m.params.includes("btcusdt@aggTrade"))).toBe(true);
  await page.getByTestId("volume-mode-delta").click();

  const t0 = makeCandles("5m", 1)[0].t;
  let id = 1000;
  const trade = (T: number, q: string, m: boolean) => {
    const f = id;
    id += 3;
    return { e: "aggTrade", E: T, a: f, s: "BTCUSDT", p: "45000", q, f, l: f + 2, T, m };
  };
  backend.push(trade(t0 - 1, "1", false)); // the trade before the candle: proves its first trade is seen
  backend.push(trade(t0 + 1_000, "6", false)); // buy 270 000
  backend.push(trade(t0 + 2_000, "4", true)); // sell 180 000
  backend.push({
    e: "kline", E: t0 + 300_001, s: "BTCUSDT",
    k: {
      t: t0, T: t0 + 299_999, s: "BTCUSDT", i: "5m", o: "45000", c: "45000", h: "45000", l: "45000",
      v: "10", n: 6, x: true, q: "450000", V: "6", Q: "270000", B: "0", f: 1000, L: 1005,
    },
  });
  backend.push(trade(t0 + 300_010, "1", false)); // a trade of the next candle: all of t0's trades are in
  await expect(chart(page)).toHaveAttribute("data-delta-check", "ok:0.000");
  await expect(page.getByTestId("delta-check")).toHaveText("aggTrade ✓");
});
