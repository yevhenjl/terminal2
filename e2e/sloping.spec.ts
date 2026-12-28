import { expect, test, type Page } from "@playwright/test";
import { makeCandles, mockBackend } from "./support/backend";
import { pickTf } from "./support/tf";

// 4h Sloping Lines (PRD §5 «Наклонные»): off by default, the same on every timeframe, and H30 when the price is back at a broken one

const chart = (page: Page) => page.getByTestId("candle-chart");
const rows = (page: Page) => page.getByTestId("hint-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rule));

const ATR = 4000;
/** Falling highs that come down to about the chart's price now, broken three candles ago; the price has been away and is back. */
function brokenLine(limit: number) {
  const candles = makeCandles("4h", limit);
  const last = candles.length - 1;
  const y = (k: number) => 45_000 + 0.1 * ATR * (last - k);
  return candles.map((c, k) => {
    const flat = { ...c, o: 25_000, h: 25_000 + ATR / 2, l: 25_000 - ATR / 2, c: 25_000 };
    if ([last - 50, last - 35, last - 20].includes(k)) return { ...flat, h: y(k) };
    if (k === last - 3) return { ...flat, h: y(k) + ATR, c: y(k) + ATR };
    if (k > last - 3 && k < last) return { ...flat, o: y(k) + ATR, h: y(k) + 1.5 * ATR, l: y(k) + ATR / 2, c: y(k) + ATR };
    return k === last ? { ...flat, o: y(k) + ATR, h: y(k) + ATR, l: 45_000, c: 45_000 } : flat;
  });
}

test("«Наклонные»: off at first; the lines, H30 once, the tooltip; the choice is saved", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const backend = await mockBackend(page, {
    settings: { fibShow: false, bookShow: false, hints: { H16: { enabled: false, sound: false, minSeverity: "info" } } }, htfCandles: { "4h": brokenLine },
  });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-sloping", "");
  expect(backend.klinesRequests.some((r) => r.tf === "4h")).toBe(false);

  const toggle = page.getByTestId("sloping-toggle");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(chart(page)).toHaveAttribute("data-sloping", /high:3:left/);
  await expect.poll(() => backend.settingsPuts.at(-1)?.slopingLines).toBe(true);
  const card = page.locator('[data-testid="hint-toast"][data-rule="H30"]');
  await expect(card).toHaveText(/Цена вернулась к пробитой 4ч наклонной 4\d{4}(\.\d)? \(3 касания\)/);
  await expect(card).toHaveAttribute("data-severity", "info");

  // under the pointer the line says what it is, and that it has no edge
  const pane = (await chart(page).locator("canvas").first().boundingBox())!;
  const tooltip = page.getByTestId("line-tooltip");
  await expect(async () => {
    for (let y = pane.y + 5; y < pane.y + pane.height && !(await tooltip.isVisible()); y += 8) await page.mouse.move(pane.x + pane.width * 0.7, y);
    await expect(tooltip).toHaveText(/4ч наклонная, 3 касания, пробита\s*На истории преимущества нет/, { timeout: 500 });
  }).toPass();

  // another timeframe has the same line and says nothing new
  await pickTf(page, "1h");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|1h");
  await expect(chart(page)).toHaveAttribute("data-sloping", /high:3:left/);
  await page.waitForTimeout(2500); // two looks of the rules
  await page.locator("body").press("Shift+H");
  await expect.poll(() => rows(page)).toEqual(["H30"]);
  await page.keyboard.press("Escape");

  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(chart(page)).toHaveAttribute("data-sloping", /high:3:left/);
  await toggle.click();
  await expect(chart(page)).toHaveAttribute("data-sloping", "");
});
