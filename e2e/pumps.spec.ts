import { expect, test } from "@playwright/test";
import { mockBackend } from "./support/backend";

// Ticket 53: «Пампы» is a tab of «Рекомендуемые». Strong and independent coins stand in a group of their own above the rest,
// and a row click opens the symbol.

const row = (symbol: string, strong: boolean, pumpShare: number) => ({
  symbol, strong, pumpShare, dumpShare: 0.51, calm: !strong, pumps: 12, bigPumps: 4, corr: 0.1, sincePumpDays: 9.5, change7dPct: 1, volumeGrowth: 1.4,
  quoteVolume24h: 9e6, price: 100, support: { price: 97, pct: -3, tf: "4h", strength: 7 }, resistance: null,
  unlock: strong ? { ts: (Math.floor(Date.now() / 86_400_000) + 3) * 86_400_000, sharePct: 3.1, estimated: true } : null,
});

test("«Пампы» shows both groups and opens a coin", async ({ page }) => {
  await mockBackend(page, { assets: true });
  await page.route("**/api/pumps", (route) => route.fulfill({
    json: { ts: Date.now(), loaded: 2, total: 2, leftOut: 0, rows: [row("ETHUSDT", true, 0.44), row("BTCUSDT", false, 0.14)] },
  }));
  await page.goto("/");
  await expect(page.getByTestId("symbol")).toHaveText("BTCUSDT");
  await page.locator("body").press("r");
  const panel = page.getByTestId("recommended-panel");
  await panel.getByTestId("recommended-tab-pumps").click();
  await expect(panel.getByTestId("pumps-group")).toHaveText([/Сильные и независимые от BTC.*· 1$/, "Остальные · 1"]);
  const rows = panel.getByTestId("pumps-row");
  await expect(rows.first()).toHaveAttribute("data-symbol", "ETHUSDT");
  await expect(rows.first().getByTestId("pumps-share")).toHaveText("44%");
  await expect(rows.first().getByTestId("pumps-fall")).toHaveText("51%");
  await expect(rows.first().getByTestId("pumps-support")).toHaveText("-3.0%");
  await expect(rows.first().getByTestId("pumps-resistance")).toHaveText("—");
  await expect(rows.first().getByTestId("pumps-unlock")).toHaveText("🔓 ≈3д");
  await expect(rows.nth(1).getByTestId("pumps-unlock")).toHaveCount(0);
  await rows.first().click();
  await expect(page.getByTestId("symbol")).toHaveText("ETHUSDT");
  await expect(panel).toBeVisible();
});
