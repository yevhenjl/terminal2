import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { parseRecording } from "../lib/fixtures/recording";
import { mockSettings } from "./support/settings";

// PRD §6 «Карта скоплений»: the Bybit book strip right of the candles. No exchange mocks here: with FIXTURES=1 the
// book worker gets snapshot A of fixtures/bybit/book-BTCUSDT.jsonl from /api/depth and its deltas from the replay.

const chart = (page: Page) => page.getByTestId("candle-chart");
const book = parseRecording(readFileSync("fixtures/bybit/book-BTCUSDT.jsonl", "utf8"));
const snapshotA = (book.rest[0].body as { result: { b: [string, string][]; a: [string, string][] } }).result;
const bookMid = (Number(snapshotA.b[0][0]) + Number(snapshotA.a[0][0])) / 2;

/** Bins of the last frame: `[from, bidUsdt, askUsdt]`. */
async function bins(page: Page): Promise<[number, number, number][]> {
  const text = (await chart(page).getAttribute("data-book-bins")) ?? "";
  return text === "" ? [] : text.split(" ").map((b) => b.split(":").map(Number) as [number, number, number]);
}

/**
 * The candles were recorded at another time than the book (≈45 300 vs ≈47 000), so the book is off screen at the
 * default zoom: dragging the price axis down squeezes the scale until the book's price is in view.
 */
async function bringBookIntoView(page: Page) {
  const box = (await chart(page).boundingBox())!;
  const x = box.x + box.width - 30;
  for (let i = 0; i < 12; i++) {
    const visible = await bins(page);
    if (visible.some(([from]) => Math.abs(from / bookMid - 1) < 0.002)) return;
    await page.mouse.move(x, box.y + 120);
    await page.mouse.down();
    await page.mouse.move(x, box.y + 320, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);
  }
}

test("the strip shows the replayed Bybit book in bins of the visible range, bids below asks", async ({ page }) => {
  await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book", "on");
  await expect(page.getByTestId("book-toggle")).toHaveAttribute("aria-pressed", "true");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await bringBookIntoView(page);
  await expect.poll(async () => (await bins(page)).some(([from]) => Math.abs(from / bookMid - 1) < 0.002), { timeout: 20_000 }).toBe(true);

  const step = Number(await chart(page).getAttribute("data-book-step"));
  const shown = await bins(page);
  // whole bins of Δ: every edge is a multiple of the step
  for (const [from] of shown) expect(Math.abs(from / step - Math.round(from / step))).toBeLessThan(1e-6);
  // bids sit at or below the asks
  const topBid = Math.max(...shown.filter(([, bid]) => bid > 0).map(([from]) => from));
  const lowAsk = Math.min(...shown.filter(([, , ask]) => ask > 0).map(([from]) => from));
  expect(topBid).toBeLessThanOrEqual(lowAsk);
  // the replay keeps moving the book: a later frame differs
  const first = await chart(page).getAttribute("data-book-bins");
  await expect.poll(() => chart(page).getAttribute("data-book-bins"), { timeout: 20_000 }).not.toBe(first);
  // the snapshot reached far below and above: its bounds are the coverage edges
  const [covBid, covAsk] = ((await chart(page).getAttribute("data-book-coverage")) ?? ":").split(":").map(Number);
  expect(covBid).toBeLessThan(bookMid * 0.9);
  expect(covAsk).toBeGreaterThan(bookMid * 1.1);
});

test("B hides and shows the strip, and the choice is saved", async ({ page }) => {
  const puts = await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await page.keyboard.press("b");
  await expect(chart(page)).toHaveAttribute("data-book", "off");
  await expect(page.getByTestId("book-toggle")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => puts.at(-1)?.bookShow).toBe(false);
  // no frames while hidden
  const lastFrame = await chart(page).getAttribute("data-book-frame-at");
  await page.waitForTimeout(800);
  expect(await chart(page).getAttribute("data-book-frame-at")).toBe(lastFrame);

  await page.getByTestId("book-toggle").click();
  await expect(chart(page)).toHaveAttribute("data-book", "on");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await expect.poll(() => puts.at(-1)?.bookShow).toBe(true);
});

test("a symbol that is not on Bybit says so, and the previous symbol's bins are gone", async ({ page }) => {
  // the fixtures hold the book of BTCUSDT only: every other symbol maps to «absent»
  await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await bringBookIntoView(page);
  await expect.poll(async () => (await bins(page)).length, { timeout: 20_000 }).toBeGreaterThan(0);
  await page.locator('[data-testid=asset-row][data-symbol=ETHUSDT]').click();
  await expect(chart(page)).toHaveAttribute("data-book-status", "absent", { timeout: 30_000 });
  expect(await bins(page)).toEqual([]);
});

test("the chart keeps ≥ 50 FPS with the strip on while it is zoomed and scrolled", async ({ page }) => {
  await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await bringBookIntoView(page);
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
  // zoom and scroll for as long as the measurement runs: every frame redraws the candles and the strip
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, i % 2 === 0 ? -120 : 120);
    await page.waitForTimeout(90);
  }
  const measured = await fps;
  test.info().annotations.push({ type: "fps", description: measured.toFixed(1) });
  console.log(`book strip FPS: ${measured.toFixed(1)}`);
  expect(measured).toBeGreaterThanOrEqual(50);
});
