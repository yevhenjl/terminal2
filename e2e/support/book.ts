import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { parseRecording } from "../../lib/fixtures/recording";

const chart = (page: Page) => page.getByTestId("candle-chart");
const book = parseRecording(readFileSync("fixtures/bybit/book-BTCUSDT.jsonl", "utf8"));
const snapshotA = (book.rest[0].body as { result: { b: [string, string][]; a: [string, string][] } }).result;
export const bookMid = (Number(snapshotA.b[0][0]) + Number(snapshotA.a[0][0])) / 2;

/** Bins of the last frame: `[from, bidUsdt, askUsdt]`. */
export async function bins(page: Page): Promise<[number, number, number][]> {
  const text = (await chart(page).getAttribute("data-book-bins")) ?? "";
  return text === "" ? [] : text.split(" ").map((b) => b.split(":").map(Number) as [number, number, number]);
}

/**
 * The candles were recorded at another time than the books (≈45 300 vs ≈47 150), so the book is off screen at the
 * default zoom: dragging the price axis down squeezes the scale until the book's price is in view.
 */
export async function bringBookIntoView(page: Page) {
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

/** `qty` coins more on one Bybit bid 0.2% under the price, in the snapshot the worker starts from: the recording is calm. */
export async function layLargeBid(page: Page, qty: number) {
  await page.route(/\/api\/depth\?exchange=bybit/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { b: [string, string][] };
    const level = body.b.findIndex(([price]) => Number(price) < bookMid * 0.998);
    body.b[level] = [body.b[level][0], String(qty)];
    await route.fulfill({ response, json: body });
  });
}
