import { expect, test } from "@playwright/test";
import { mockBackend } from "./support/backend";

// Ticket 50: «Монеты в игре» is a tab of «Рекомендуемые». The list of the snapshot is shown, an `inPlay` event replaces
// it, and a row click opens the symbol.

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const row = (symbol: string, low24h: number, high24h: number, funding8hPct: number | null) => ({
  symbol, rangePct: (high24h / low24h - 1) * 100, high24h, low24h, quoteVolume24h: 90_000_000, funding8hPct,
});

test("«Монеты в игре» follows the server's list and opens a coin", async ({ page }) => {
  await mockBackend(page, { assets: true });
  await page.route("**/api/stream", (route) => {
    const tickers = ["BTCUSDT", "ETHUSDT"].map((symbol, i) => ({ symbol, last: 1000 * (2 - i), change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1) }));
    const body = "retry: 60000\n"
      + sse("snapshot", { ts: Date.now(), tickers, inPlay: { ts: Date.now(), rows: [row("BTCUSDT", 1900, 2000, 0.01)] } })
      + sse("inPlay", { ts: Date.now(), rows: [row("ETHUSDT", 800, 1200, -0.25), row("BTCUSDT", 1900, 2000, 0.01)] });
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  await page.goto("/");
  await expect(page.getByTestId("symbol")).toHaveText("BTCUSDT");
  await page.locator("body").press("r");
  const panel = page.getByTestId("recommended-panel");
  await panel.getByTestId("recommended-tab-inPlay").click();
  const rows = panel.getByTestId("in-play-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute("data-symbol", "ETHUSDT");
  await expect(rows.first().getByTestId("in-play-range")).toHaveText("50.0%");
  await expect(rows.first().getByTestId("in-play-funding")).toHaveText("-0.2500%");
  await rows.first().click();
  await expect(page.getByTestId("symbol")).toHaveText("ETHUSDT");
  await expect(panel).toBeVisible();
});
