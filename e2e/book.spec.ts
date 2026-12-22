import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { parseRecording } from "../lib/fixtures/recording";
import { mockSettings } from "./support/settings";

// PRD §6 «Карта скоплений»: the book strip right of the candles. No exchange mocks here: with FIXTURES=1 the book
// worker gets snapshot A of fixtures/bybit/book-BTCUSDT.jsonl and of fixtures/binance/book-BTCUSDT.jsonl (recorded
// together) from /api/depth and their streams from the replay.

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
 * The candles were recorded at another time than the books (≈45 300 vs ≈47 150), so the book is off screen at the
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
  // bids sit below the asks; in «Сумма» the two exchanges' quotes differ by a few dollars (the recording has Bybit's
  // ask under Binance's bid at moments), so the summed book may cross by one bin
  const topBid = Math.max(...shown.filter(([, bid]) => bid > 0).map(([from]) => from));
  const lowAsk = Math.min(...shown.filter(([, , ask]) => ask > 0).map(([from]) => from));
  expect(topBid).toBeLessThanOrEqual(lowAsk + step + 1e-9);
  // the replay keeps moving the book: a later frame differs
  const first = await chart(page).getAttribute("data-book-bins");
  await expect.poll(() => chart(page).getAttribute("data-book-bins"), { timeout: 20_000 }).not.toBe(first);
  // «Сумма» by default: both books live; each has its own coverage edges. Bybit's snapshot reaches far below and
  // above, Binance's 1000 levels only a fraction of a percent
  await expect(chart(page)).toHaveAttribute("data-book-source", "sum");
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:live binance:live", { timeout: 30_000 });
  await expect(page.getByTestId("book-source-sum")).toHaveAttribute("aria-pressed", "true");
  const cov = await coverage(page);
  expect(cov.bybit[0]).toBeLessThan(bookMid * 0.9);
  expect(cov.bybit[1]).toBeGreaterThan(bookMid * 1.1);
  expect(cov.binance[0]).toBeGreaterThan(bookMid * 0.99);
  expect(cov.binance[1]).toBeLessThan(bookMid * 1.01);
});

/** Coverage edges of the last frame per exchange: `[bid, ask]`. */
async function coverage(page: Page): Promise<Record<string, [number, number]>> {
  const text = (await chart(page).getAttribute("data-book-coverage")) ?? "";
  return Object.fromEntries(text.split(" ").filter(Boolean).map((c) => {
    const [exchange, bid, ask] = c.split(":");
    return [exchange, [Number(bid), Number(ask)]];
  }));
}

test("the strip header switches the Book Source between Bybit, Binance and «Сумма», and saves it", async ({ page }) => {
  const puts = await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:live binance:live", { timeout: 30_000 });
  await bringBookIntoView(page);
  await expect.poll(async () => (await bins(page)).some(([from]) => Math.abs(from / bookMid - 1) < 0.002), { timeout: 20_000 }).toBe(true);
  const near = async () => {
    const all = await bins(page);
    return new Map(all.filter(([from]) => Math.abs(from / bookMid - 1) < 0.002).map(([from, bid, ask]) => [from, bid + ask]));
  };
  // the replay is over by now (×20): the books stand still, so the three sources can be compared bin by bin
  await page.waitForTimeout(4000);
  const sum = await near();

  await page.getByTestId("book-source-binance").click();
  await expect(chart(page)).toHaveAttribute("data-book-source", "binance");
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "binance:live", { timeout: 30_000 });
  await expect(page.getByTestId("book-source-binance")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => puts.at(-1)?.bookSource).toBe("binance");
  expect(Object.keys(await coverage(page))).toEqual(["binance"]);
  const binance = await near();

  await page.getByTestId("book-source-bybit").click();
  await expect(chart(page)).toHaveAttribute("data-book-source", "bybit");
  // Bybit was closed while Binance alone was shown: it syncs again, from the start of its replay
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:live", { timeout: 30_000 });
  await expect.poll(() => puts.at(-1)?.bookSource).toBe("bybit");
  expect(Object.keys(await coverage(page))).toEqual(["bybit"]);

  await page.getByTestId("book-source-sum").click();
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:live binance:live", { timeout: 30_000 });
  await expect.poll(() => puts.at(-1)?.bookSource).toBe("sum");
  // the Binance part of the sum is the Binance book: no bin of the sum holds less than it
  for (const [from, usdt] of binance) expect(sum.get(from) ?? 0).toBeGreaterThanOrEqual(usdt - 1);
});

test("with «Показывать RPI» the Binance RPI book is kept as its own layer", async ({ page }) => {
  await mockSettings(page, { rpi: true, bookSource: "binance" });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "binance:live", { timeout: 30_000 });
  await expect(chart(page)).toHaveAttribute("data-book-rpi", "on", { timeout: 30_000 });
});

test("a hidden tab stops redrawing the strip; back in view the books are rebuilt from fresh snapshots", async ({ page }) => {
  await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:live binance:live", { timeout: 30_000 });
  const setHidden = (hidden: boolean) => page.evaluate((h) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  // a glance at another tab rebuilds nothing
  await setHidden(true);
  await page.waitForTimeout(300);
  await setHidden(false);
  await page.waitForTimeout(300);
  expect(await chart(page).getAttribute("data-book-rebuilt-at")).toBeNull();
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:live binance:live");

  await setHidden(true);
  await page.waitForTimeout(300);
  const lastFrame = await chart(page).getAttribute("data-book-frame-at");
  await page.waitForTimeout(2000);
  expect(await chart(page).getAttribute("data-book-frame-at")).toBe(lastFrame);
  await setHidden(false);
  await expect(chart(page)).toHaveAttribute("data-book-rebuilt-at", /\d+/);
  // both books were dropped and are waiting for a fresh snapshot (the finished replay sends no more events, so in
  // this test they stay there; the unit tests follow the rebuild to the end)
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:resyncing binance:resyncing", { timeout: 5_000 });
  await expect.poll(async () => (await bins(page)).length).toBe(0);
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
  await mockSettings(page, { bookSource: "bybit" });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await bringBookIntoView(page);
  await expect.poll(async () => (await bins(page)).length, { timeout: 20_000 }).toBeGreaterThan(0);
  await page.locator('[data-testid=asset-row][data-symbol=ETHUSDT]').click();
  await expect(chart(page)).toHaveAttribute("data-book-status", "absent", { timeout: 30_000 });
  expect(await bins(page)).toEqual([]);
});

test("«Сумма» of a symbol that is not on Bybit shows the Binance book alone", async ({ page }) => {
  await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-source", "sum", { timeout: 30_000 });
  await page.locator('[data-testid=asset-row][data-symbol=ETHUSDT]').click();
  await expect(chart(page)).toHaveAttribute("data-book-source", "binance", { timeout: 30_000 });
  await expect(page.getByTestId("book-source")).toHaveAttribute("data-shown", "binance");
  await expect(page.getByTestId("book-source-sum")).toHaveText("Σ → Binance");
  await expect(page.getByTestId("book-source-sum")).toHaveAccessibleName("Сумма → Binance");
  // the longest header still is one line inside the strip: neither over its bars and status lines nor over the candles
  const header = (await page.getByTestId("book-source").boundingBox())!;
  expect(header.width).toBe(160);
  for (const source of ["bybit", "binance", "sum"]) {
    const button = (await page.getByTestId(`book-source-${source}`).boundingBox())!;
    expect(button.height, source).toBeLessThanOrEqual(20);
    expect(button.x, source).toBeGreaterThanOrEqual(header.x);
    expect(button.x + button.width, source).toBeLessThanOrEqual(header.x + header.width);
  }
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

test("Walls are found on the replayed books, the top bar shows the imbalance, and a bar has a tooltip", async ({ page }) => {
  await mockSettings(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-status", "live", { timeout: 30_000 });
  await bringBookIntoView(page);
  // PRD §6: the real BTC book has Walls within ±3% of mid, whatever the zoom; each is «новая» until it has held 30 s
  await expect.poll(async () => (await chart(page).getAttribute("data-book-walls")) ?? "", { timeout: 20_000 }).not.toBe("");
  const walls = ((await chart(page).getAttribute("data-book-walls")) ?? "").split(" ").map((w) => w.split(":"));
  for (const [side, from, usdt, state] of walls) {
    expect(["bid", "ask"]).toContain(side);
    expect(Math.abs(Number(from) / bookMid - 1)).toBeLessThanOrEqual(0.031);
    expect(Number(usdt)).toBeGreaterThanOrEqual(25_000);
    expect(["on", "new"]).toContain(state);
  }
  // «Дисбаланс» ±0.5% and ±1% in the top bar, each within −1…+1
  await expect(page.getByTestId("book-imbalance")).toBeVisible();
  for (const pct of ["0.5", "1"]) {
    const value = Number(await page.getByTestId(`book-imbalance-${pct}`).getAttribute("data-value"));
    expect(value).toBeGreaterThanOrEqual(-1);
    expect(value).toBeLessThanOrEqual(1);
  }
  // hovering the strip over a bar shows its range and size
  const box = (await chart(page).boundingBox())!;
  const scaleWidth = 70;
  const x = box.x + box.width - scaleWidth - 6;
  let shown = false;
  let wallLine = "";
  // walk down the strip: every bar has a tooltip; a Wall's says how long it has stood, how far it is and its absorb time
  for (let y = box.y + 60; y < box.y + box.height * 0.55 && !wallLine; y += 2) {
    await page.mouse.move(x, y);
    if (!(await page.getByTestId("book-tooltip").isVisible())) continue;
    if (!shown) {
      shown = true;
      await expect(page.getByTestId("book-tooltip")).toContainText("USDT");
      await expect(page.getByTestId("book-tooltip")).toContainText("BTC");
    }
    const wall = page.getByTestId("book-tooltip-wall");
    if (await wall.count()) wallLine = (await wall.first().textContent()) ?? "";
  }
  expect(shown).toBe(true);
  expect(wallLine).toMatch(/Плотность.*живёт \d+ с · \d+\.\d\d%.* ATR · поглощение ≈/);
  // B hides the strip and the readout with it
  await page.mouse.move(box.x + 50, box.y + 50);
  await page.keyboard.press("b");
  await expect(page.getByTestId("book-imbalance")).toHaveCount(0);
});

test("a large order laid into the replayed book raises the book Hints: H06 at the Wall, H13 for the imbalance", async ({ page }) => {
  await mockSettings(page);
  // the recording is calm: 3000 BTC more on one Bybit bid 0.2% under the price, in the snapshot the worker starts from
  await page.route(/\/api\/depth\?exchange=bybit/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { b: [string, string][] };
    const level = body.b.findIndex(([price]) => Number(price) < bookMid * 0.998);
    body.b[level] = [body.b[level][0], "3000"];
    await route.fulfill({ response, json: body });
  });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:live binance:live", { timeout: 30_000 });
  const toast = (rule: string) => page.locator(`[data-testid="hint-toast"][data-rule="${rule}"]`);
  await expect(toast("H06")).toHaveText(/Цена у плотности на покупку: 1\d\dM на 470\d\d/, { timeout: 30_000 });
  await expect(toast("H13")).toHaveText(/Перевес покупателей в стакане \d\d%/, { timeout: 30_000 });
});
