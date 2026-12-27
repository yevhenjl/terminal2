import { expect, test } from "@playwright/test";
import { mockBackend } from "./support/backend";

// «Просыпаются» (PRD §10.11) is a tab of «Рекомендуемые». The list of the snapshot is shown, a `waking` event replaces it, and a
// row click opens the symbol. All tabs stay inside the panel, also when the counters make their row too long for one line.

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const row = (symbol: string, times: number, strong: boolean) => ({
  symbol, times, hourTurnover: 1_415_000, rangePct: 11.6, change24hPct: 9.8, oiChg15mPct: 7, pumps: strong ? 26 : null, strong, since: Date.now(),
});

test("«Просыпаются» follows the server's list and opens a coin", async ({ page }) => {
  await mockBackend(page, { assets: true });
  await page.route("**/api/stream", (route) => {
    const tickers = ["BTCUSDT", "ETHUSDT"].map((symbol, i) => ({ symbol, last: 1000 * (2 - i), change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1) }));
    const body = "retry: 60000\n"
      + sse("snapshot", { ts: Date.now(), tickers, waking: { ts: Date.now(), rows: [row("BTCUSDT", 12, false)], known: 2, total: 2 } })
      + sse("waking", { ts: Date.now(), rows: [row("ETHUSDT", 27.4, true), row("BTCUSDT", 40, false)], known: 2, total: 2 });
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  await page.goto("/");
  await expect(page.getByTestId("symbol")).toHaveText("BTCUSDT");
  await page.locator("body").press("r");
  const panel = page.getByTestId("recommended-panel");
  const tab = panel.getByTestId("recommended-tab-waking");
  await expect(tab).toHaveText("Просыпаются 2");
  const box = (await panel.boundingBox())!;
  for (const t of await panel.getByRole("tab").all()) {
    const b = (await t.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width);
  }
  await tab.click();
  const rows = panel.getByTestId("waking-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute("data-symbol", "ETHUSDT");
  await expect(rows.first().getByTestId("waking-times")).toHaveText("×27");
  await rows.first().click();
  await expect(page.getByTestId("symbol")).toHaveText("ETHUSDT");
  await expect(panel).toBeVisible();
});
