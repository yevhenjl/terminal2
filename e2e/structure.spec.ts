import { expect, test, type Page } from "@playwright/test";
import type { Candle, HtfTF, TF } from "../lib/types";
import { makeCandles, mockBackend } from "./support/backend";
import { pickTf } from "./support/tf";

// The layer «Структура» (PRD §5): off by default and beside the other levels, the same on every timeframe; H31 at a sweep of equal lows

const chart = (page: Page) => page.getByTestId("candle-chart");
const M15 = 900_000;
/** Flat candles, some of them replaced, counted from the newest one. */
const flat = (tf: TF | HtfTF, limit: number, over: Record<number, Partial<Candle>>) =>
  makeCandles(tf, limit).map((c, i) => ({ ...c, o: 45_000, h: 45_050, l: 44_950, c: 45_000, ...over[limit - 1 - i] }));

test("«Структура»: off at first; levels, context, H31, the tooltip; the choice is saved and nothing else changes", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const backend = await mockBackend(page, {
    settings: { fibShow: false, bookShow: false, hints: { H16: { enabled: false, sound: false, minSeverity: "info" } } },
    htfCandles: {
      "15m": (limit) => flat("15m", limit, { 30: { l: 44_800 }, 20: { l: 44_805 } }),
      "1h": (limit) => flat("1h", limit, { 30: { h: 45_200 }, 22: { o: 45_000, c: 44_900, l: 44_850 }, 15: { h: 45_300, c: 45_250 } }),
      "4h": (limit) => flat("4h", limit, { 30: { l: 44_000 }, 20: { l: 43_800, c: 43_900 } }),
      "1d": (limit) => flat("1d", limit, { 30: { h: 46_000 }, 20: { h: 46_500, c: 46_400 } }),
    },
  });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-structure", "");
  await expect(page.getByTestId("structure-legend")).toHaveCount(0);
  expect(backend.klinesRequests.some((r) => r.tf === "4h" || r.tf === "15m")).toBe(false);

  const toggle = page.getByTestId("structure-toggle");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(chart(page)).toHaveAttribute("data-structure", /equal:low:44800 .*block:low:44850-45050/);
  await expect(page.getByTestId("structure-legend")).toHaveText(/^D1 ▲ · 4ч ▼ · discount \d+%$/);
  await expect.poll(() => backend.settingsPuts.at(-1)?.structureLayer).toBe(true);

  // under the pointer a level says what it is, and that it has no edge
  const pane = (await chart(page).locator("canvas").first().boundingBox())!;
  const tooltip = page.getByTestId("line-tooltip");
  await expect(async () => {
    for (let y = pane.y + 5; y < pane.y + pane.height && !(await tooltip.isVisible()); y += 6) await page.mouse.move(pane.x + pane.width * 0.8, y);
    await expect(tooltip).toHaveText(/(EQL 44800|Order Block 1ч 44850–45050)\s*На истории преимущества нет/, { timeout: 500 });
  }).toPass();

  // the 15m candle that has just closed took the lows and came back
  const t = Math.floor(Date.now() / M15) * M15 - M15;
  const kline = (open: number, closed: boolean, low: number) => ({
    e: "kline", E: Date.now(), s: "BTCUSDT",
    k: { t: open, T: open + M15 - 1, s: "BTCUSDT", i: "15m", f: 1, L: 2, o: "45000", c: "45000", h: "45050", l: String(low), v: "1", n: 1, x: closed, q: "1", V: "1", Q: "1", B: "0" },
  });
  backend.push(kline(t + M15, true, 44_700));
  await expect(chart(page)).toHaveAttribute("data-structure", /equal:low:44800:swept/);
  const card = page.locator('[data-testid="hint-toast"][data-rule="H31"]');
  await expect(card).toHaveText(/Сняты равные минимумы 44800, закрытие обратно/);
  await expect(card).toHaveAttribute("data-severity", "info");

  // another timeframe has the same levels; the other switches are as they were
  await pickTf(page, "1h");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|1h");
  await expect(chart(page)).toHaveAttribute("data-structure", /equal:low:44800:swept/);
  await expect(page.getByTestId("sloping-toggle")).toHaveAttribute("aria-pressed", "false");

  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("structure-legend")).toHaveText(/^D1 ▲/);
  await toggle.click();
  await expect(chart(page)).toHaveAttribute("data-structure", "");
  await expect(page.getByTestId("structure-legend")).toHaveCount(0);
});
