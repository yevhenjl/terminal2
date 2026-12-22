import { expect, test, type Page } from "@playwright/test";
import { mockBackend } from "./support/backend";

// The browser half of «Impulse in the UI ≤ 3 s» (PRD §10.7 acceptance, T14): from the `diff` and
// `signal` events reaching the page to the ⚡ on screen. The server half (exchange frame → `signal`
// on the stream, ≤ 1 s) is lib/server/impulse-latency.test.ts, on a replayed recording.

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const tickers = SYMBOLS.map((symbol, i) => ({ symbol, last: 100 * (3 - i), change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1) }));
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * `/api/stream`: the first connection is a quiet market; EventSource reconnects after 300 ms, and the
 * second one carries the Impulse (`diff` + `signal`). Later connections are its fresh snapshots.
 */
async function setup(page: Page) {
  await mockBackend(page, { assets: true });
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: SYMBOLS.map((symbol) => ({ symbol, tickSize: "0.01", pricePrecision: 2 })), tickers: [] } }),
  );
  let connections = 0;
  const impulseSentAt: number[] = [];
  await page.route("**/api/stream", (route) => {
    const n = connections++;
    const now = Date.now();
    const impulse = { id: "impulse5m-SOLUSDT-long-1", symbol: "SOLUSDT", side: "long", state: "active", m5Pct: 5.53, r5Pct: 5.1, since: now, tailSince: null, oiChg15mPct: 1.84 };
    // the server's Reversal Setup of the pump (PRD §10.7): the page only shows it
    const reversal = {
      id: "reversal-SOLUSDT-short-1", ts: now, symbol: "SOLUSDT", state: "exhaustion", e: 78.6, components: { vwap: 1 }, reasons: ["+3.1σ от VWAP"],
      calibrated: false, side: "short", a: { t: now - 600_000, price: 95 }, b: { t: now, price: 100 }, level: 99, oneMinute: "ok", noData: [], since: now,
    };
    let body = "retry: 300\n";
    if (n === 0) body += sse("snapshot", { ts: now, tickers, impulses: [] });
    else if (n === 1) {
      body += sse("snapshot", { ts: now, tickers, impulses: [] });
      body += sse("diff", { ts: now, impulses: [impulse], removed: [] });
      body += sse("reversal", { ts: now, rows: [reversal], removed: [] });
      body += sse("signal", { ts: now, signal: { id: impulse.id, ts: now, symbol: "SOLUSDT", kind: "impulse5m", side: "long", movePct: 5.53 } });
      impulseSentAt.push(now);
    } else body += sse("snapshot", { ts: now, tickers, impulses: [{ ...impulse, since: impulseSentAt[0] }], reversals: [reversal] });
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  return { impulseSentAt };
}

const assetRow = (page: Page, symbol: string) => page.locator(`[data-testid="asset-row"][data-symbol="${symbol}"]`);

test("an Impulse shows up ≤ 3 s after its event: ⚡ in the list, counter on the button, row in «Рекомендуемые»", async ({ page }) => {
  const { impulseSentAt } = await setup(page);
  await page.goto("/");
  await expect(assetRow(page, "SOLUSDT")).toBeVisible();

  await expect.poll(() => impulseSentAt.length, { timeout: 30_000 }).toBe(1);
  await expect(assetRow(page, "SOLUSDT").getByTestId("asset-badge")).toHaveText("⚡", { timeout: 3000 });
  expect(Date.now() - impulseSentAt[0]).toBeLessThanOrEqual(3000);
  await expect(page.getByTestId("recommended-count")).toHaveText("1");
  await expect(page.getByTestId("recommended-count")).toHaveClass(/signal-pulse/);
  await expect(assetRow(page, "BTCUSDT").getByTestId("asset-badge")).toHaveCount(0);

  // `R` opens the panel on «Топ для скальпа»; on the Impulse tab a row click opens the symbol and the panel stays open
  await page.locator("body").press("r");
  const panel = page.getByTestId("recommended-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("recommended-tab-top")).toHaveAttribute("aria-selected", "true");
  await panel.getByTestId("recommended-tab-impulse").click();
  const impulseRow = panel.getByTestId("impulse-row");
  await expect(impulseRow).toHaveCount(1);
  await expect(impulseRow).toContainText("SOL");
  await expect(impulseRow).toContainText("▲ вверх");
  await expect(impulseRow).toContainText("+5.53%");
  await expect(impulseRow.getByTestId("impulse-oi")).toHaveText("+1.84%");
  await expect(impulseRow.getByTestId("impulse-reversal")).toHaveText("Истощение 79");
  await impulseRow.click();
  await expect(page.getByTestId("symbol")).toHaveText("SOLUSDT");
  await expect(panel).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await page.getByTestId("recommended-button").click();
  await expect(panel).toBeVisible();
});
