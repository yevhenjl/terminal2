import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { DEFAULTS } from "../config/defaults";
import { parseRecording } from "../lib/fixtures/recording";
import { mockSettings } from "./support/settings";

// PRD §6 «Тепловая карта стакана во времени»: the book worker keeps a column a second of the replayed books (FIXTURES=1,
// the same books as e2e/book.spec.ts); each candle shows the per-bin average over its seconds.

const chart = (page: Page) => page.getByTestId("candle-chart");
const book = parseRecording(readFileSync("fixtures/bybit/book-BTCUSDT.jsonl", "utf8"));
const snapshotA = (book.rest[0].body as { result: { b: [string, string][]; a: [string, string][] } }).result;
const bookMid = (Number(snapshotA.b[0][0]) + Number(snapshotA.a[0][0])) / 2;

/**
 * The replayed candles are old, the heatmap's columns carry today's time: `/api/time` answers with the time of the
 * last served 5m candle, so the page's exchange clock (browser time + offset) puts the columns on it.
 */
async function alignClockWithCandles(page: Page) {
  let lastT: (t: number) => void = () => {};
  const last = new Promise<number>((resolve) => { lastT = resolve; });
  await page.route("**/api/klines?*", async (route) => {
    // a request still in flight when the test ends (the HTF levels' daily candles are slow to fail on fixtures)
    // rejects here; that is not the test's failure
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    const body = (await response.json()) as { candles: { t: number }[] };
    if (new URL(route.request().url()).searchParams.get("tf") === "5m" && body.candles.length > 0) lastT(body.candles.at(-1)!.t);
    await route.fulfill({ response, json: body });
  });
  await page.route("**/api/time", async (route) => route.fulfill({ json: { exchangeTime: (await last) + 60_000 } }));
}

/** Drags the price axis until the book's price is in view (the candles were recorded ≈ 2 000 lower). */
async function bringBookIntoView(page: Page) {
  const box = (await chart(page).boundingBox())!;
  const x = box.x + box.width - 30;
  for (let i = 0; i < 12; i++) {
    const text = (await chart(page).getAttribute("data-book-bins")) ?? "";
    if (text.split(" ").some((b) => Math.abs(Number(b.split(":")[0]) / bookMid - 1) < 0.002)) return;
    await page.mouse.move(x, box.y + 120);
    await page.mouse.down();
    await page.mouse.move(x, box.y + 320, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);
  }
}

test("on by default for 5m; T switches it for the shown timeframe and the choice is saved", async ({ page }) => {
  const puts = await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-heatmap", "on");
  await expect(page.getByTestId("heatmap-toggle")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("t");
  await expect(chart(page)).toHaveAttribute("data-heatmap", "off");
  await expect.poll(() => puts.at(-1)?.heatmap).toEqual({ "1m": false, "5m": false, "15m": false, "1h": false, "4h": false });
  // 15m has its own switch, off by default
  await page.keyboard.press("3");
  await expect(chart(page)).toHaveAttribute("data-heatmap", "off");
  await page.getByTestId("heatmap-toggle").click();
  await expect(chart(page)).toHaveAttribute("data-heatmap", "on");
  await expect.poll(() => puts.at(-1)?.heatmap).toEqual({ "1m": false, "5m": false, "15m": true, "1h": false, "4h": false });
});

test("keeps a column a second with Δ = 0.05% of the price, and draws the history under the last candle", async ({ page }) => {
  await mockSettings(page);
  await alignClockWithCandles(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await expect.poll(async () => Number(await chart(page).getAttribute("data-heatmap-columns")), { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
  const step = Number(await chart(page).getAttribute("data-heatmap-step"));
  // 0.05% of ≈ 47 150 in ticks of 0.1
  expect(Math.abs(step - bookMid * 0.0005)).toBeLessThanOrEqual(0.1);
  expect(Math.abs(step * 10 - Math.round(step * 10))).toBeLessThan(1e-9);
  const since = Number(await chart(page).getAttribute("data-heatmap-since"));
  expect(since).toBeGreaterThan(0);
  // about a column a second
  const before = Number(await chart(page).getAttribute("data-heatmap-columns"));
  await page.waitForTimeout(3000);
  const after = Number(await chart(page).getAttribute("data-heatmap-columns"));
  expect(after - before).toBeGreaterThanOrEqual(2);
  expect(after - before).toBeLessThanOrEqual(5);
  // all of it falls on one candle, whose open is the history's start floored to 5 m
  const candles = ((await chart(page).getAttribute("data-heatmap-candles")) ?? "").split(" ").map((c) => c.split(":").map(Number));
  expect(candles[0][0]).toBe(Math.floor(since / 300_000) * 300_000);
  await bringBookIntoView(page);
  // drawn under that candle, with «история с HH:MM» at its left edge
  await expect.poll(async () => (await chart(page).getAttribute("data-heatmap-drawn")) ?? "", { timeout: 10_000 }).toMatch(/^[1-9]\d*:label$/);
  // the history starts at the last candle, right by the strip: its label stays clear of the source switch above the strip
  // and of the column of the period level labels («1д PH»), which are on by default
  await expect.poll(async () => (await chart(page).getAttribute("data-heatmap-label")) ?? "").toMatch(/^[\d.]+:[\d.]+$/);
  const labelRight = Number((await chart(page).getAttribute("data-heatmap-label"))!.split(":")[1]);
  const chartX = (await chart(page).boundingBox())!.x;
  expect(chartX + labelRight).toBeLessThanOrEqual((await page.getByTestId("book-source").boundingBox())!.x - DEFAULTS.levels.style.labelColumnPx);

  await page.keyboard.press("t");
  await expect(chart(page)).toHaveAttribute("data-heatmap", "off");
  await expect(chart(page)).toHaveAttribute("data-heatmap-drawn", "");
});

test("the heatmap keeps its history while the strip is hidden", async ({ page }) => {
  await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await expect.poll(async () => Number(await chart(page).getAttribute("data-heatmap-columns")), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  const since = await chart(page).getAttribute("data-heatmap-since");
  await page.keyboard.press("b");
  await expect(chart(page)).toHaveAttribute("data-book", "off");
  const columns = Number(await chart(page).getAttribute("data-heatmap-columns"));
  await expect.poll(async () => Number(await chart(page).getAttribute("data-heatmap-columns")), { timeout: 10_000 }).toBeGreaterThan(columns + 1);
  expect(await chart(page).getAttribute("data-heatmap-since")).toBe(since);
  // a glance at 15m (where the heatmap is off) keeps recording: back on 5m the history still starts where it did
  await page.keyboard.press("3");
  await expect(chart(page)).toHaveAttribute("data-heatmap", "off");
  await page.waitForTimeout(1500);
  await page.keyboard.press("2");
  await expect(chart(page)).toHaveAttribute("data-heatmap", "on");
  await expect.poll(() => chart(page).getAttribute("data-heatmap-since"), { timeout: 10_000 }).toBe(since);
});

test("after a timeframe switch the heatmap's candles are the new timeframe's", async ({ page }) => {
  await mockSettings(page, { heatmap: { "1m": false, "5m": true, "15m": true, "1h": true, "4h": true } });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await expect.poll(async () => Number(await chart(page).getAttribute("data-heatmap-columns")), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  for (const [key, tfMs] of [["4", 3_600_000], ["3", 900_000]] as const) {
    await page.keyboard.press(key);
    await expect.poll(async () => (await chart(page).getAttribute("data-heatmap-candles")) ?? "", { timeout: 10_000 }).not.toBe("");
    const candles = ((await chart(page).getAttribute("data-heatmap-candles")) ?? "").split(" ").map((c) => Number(c.split(":")[0]));
    for (const t of candles) expect(t % tfMs).toBe(0);
  }
});

test("the chart keeps ≥ 50 FPS with the heatmap and the strip on while it is zoomed and scrolled", async ({ page }) => {
  await mockSettings(page);
  await alignClockWithCandles(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await bringBookIntoView(page);
  await expect.poll(async () => (await chart(page).getAttribute("data-heatmap-drawn")) ?? "", { timeout: 15_000 }).toMatch(/^[1-9]/);
  const box = (await chart(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  const fps = page.evaluate(() => new Promise<number>((resolve) => {
    let frames = 0;
    const start = performance.now();
    const tick = () => {
      frames++;
      const elapsed = performance.now() - start;
      if (elapsed < 3000) requestAnimationFrame(tick);
      else resolve((frames * 1000) / elapsed);
    };
    requestAnimationFrame(tick);
  }));
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, i % 2 === 0 ? -120 : 120);
    await page.waitForTimeout(90);
  }
  const measured = await fps;
  test.info().annotations.push({ type: "fps", description: measured.toFixed(1) });
  console.log(`heatmap + strip FPS: ${measured.toFixed(1)}`);
  expect(measured).toBeGreaterThanOrEqual(50);
});
