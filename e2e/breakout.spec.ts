import { expect, test, type Page } from "@playwright/test";
import { mockBackend } from "./support/backend";

// Ticket 12 acceptance: «click a breakout row → chart shows the level». The stream carries one long Breakout of
// ETHUSDT (the payload of PRD §10.5); the click opens ETHUSDT on 5m with the level drawn dashed, a double click
// opens 15m.

const LEVEL = 1012.3;
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

async function setup(page: Page) {
  const backend = await mockBackend(page, { assets: true });
  await page.route("**/api/stream", (route) => {
    const now = Date.now();
    const tickers = ["BTCUSDT", "ETHUSDT"].map((symbol, i) => ({ symbol, last: 1000 * (2 - i), change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1) }));
    const breakout = {
      id: "breakout15m-ETHUSDT-long-1", symbol: "ETHUSDT", side: "long", state: "breaking", level: LEVEL, price: 1015.1,
      distPct: 0.28, distAtr: 0.41, rvol: 2.4, oiChg3Pct: 1.8, strength: 78, overheated: false, since: now - 60_000, stateSince: now - 30_000,
    };
    const body = "retry: 1000\n" + sse("snapshot", { ts: now, tickers, impulses: [], breakouts: [breakout], warmup: { ready: 2, total: 2 } });
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  return backend;
}

const chart = (page: Page) => page.getByTestId("candle-chart");

test("a Breakout row opens its symbol on 5m with the breakout level drawn; a double click opens 15m", async ({ page }) => {
  await setup(page);
  await page.goto("/");
  const eth = page.locator('[data-testid="asset-row"][data-symbol="ETHUSDT"]');
  await expect(eth.getByTestId("asset-badge")).toHaveText("▲");
  await expect(page.getByTestId("recommended-count")).toHaveText("1");

  await page.getByTestId("recommended-button").click();
  const panel = page.getByTestId("recommended-panel");
  await panel.getByTestId("recommended-tab-breakoutLong").click();
  const row = panel.getByTestId("breakout-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Пробой");
  await expect(row.getByTestId("breakout-level")).toHaveText("1012.3");
  await expect(row.getByTestId("breakout-strength")).toHaveText("78");

  await row.click();
  await expect(page.getByTestId("symbol")).toHaveText("ETHUSDT");
  await expect(chart(page)).toHaveAttribute("data-key", "ETHUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-level", String(LEVEL));
  await expect(panel).toBeVisible();

  await row.dblclick();
  await expect(chart(page)).toHaveAttribute("data-key", "ETHUSDT|15m");
  await expect(chart(page)).toHaveAttribute("data-level", String(LEVEL));

  // another symbol from the asset list: its chart has no level
  await page.keyboard.press("Escape");
  await page.locator('[data-testid="asset-row"][data-symbol="BTCUSDT"]').click();
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|15m");
  await expect(chart(page)).not.toHaveAttribute("data-level", /.+/);
});
