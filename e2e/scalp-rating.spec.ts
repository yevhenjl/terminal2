import { expect, test } from "@playwright/test";
import { mockBackend } from "./support/backend";

// Ticket 27: «Топ для скальпа» is the panel's default tab. The stream's snapshot carries a rating of two rows, then a
// `rating` event reorders them; a row click opens its symbol, hovering SR shows the breakdown.

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const features = {
  er12: 0.62, costRatio: 0.2, natr5: 0.55, rvolTod1h: 2.4, rvolSource: "tod", beta: 1.1, rs: 0.8, chop: 40, spreadBps: 1.2,
  quoteVol24h: 500_000_000, oiChg15m: 1, oiChg1h: 3, cvd1h: 1000, funding8h: 0.01, hourReturnPct: 1.5,
};
const row = (symbol: string, rank: number, sr: number, over: Record<string, unknown> = {}) => ({
  rank, symbol, sr, srRaw: sr, side: "long", dSource: "hourReturn", signal: null,
  components: { eff: 1, liq: 0.8 }, points: { eff: 40, liq: 16 }, penalties: [], features,
  reasons: ["ER 0.62", "оборот 500M"], expectancyR: null, hitRate: null, calibrated: false, ...over,
});
const rating = (rows: unknown[]) => ({
  ts: Date.now(), rows, scores: {}, betas: { BTCUSDT: 1, ETHUSDT: 1.37 }, warmup: { ready: 2, total: 2 }, calibrated: false, gaps: [],
});

test("«Топ для скальпа» opens by default, follows `rating` events, opens a symbol and shows the SR breakdown", async ({ page }) => {
  await mockBackend(page, { assets: true });
  await page.route("**/api/stream", (route) => {
    const tickers = ["BTCUSDT", "ETHUSDT"].map((symbol, i) => ({ symbol, last: 1000 * (2 - i), change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1) }));
    const body = "retry: 60000\n"
      + sse("snapshot", {
        ts: Date.now(), tickers, impulses: [], breakouts: [], warmup: { ready: 2, total: 2 },
        rating: rating([row("BTCUSDT", 1, 70), row("ETHUSDT", 2, 60)]),
      })
      + sse("rating", rating([
        row("ETHUSDT", 1, 75, { side: "short", dSource: "signal", signal: { kind: "impulse5m" }, penalties: [{ code: "chop", points: 10 }] }),
        row("BTCUSDT", 2, 70),
      ]));
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  await page.goto("/");
  await expect(page.getByTestId("symbol")).toHaveText("BTCUSDT");
  await expect(page.getByTestId("context-beta")).toHaveText("β 1.00"); // the context strip: β of the active symbol
  await page.locator("body").press("r");
  const panel = page.getByTestId("recommended-panel");
  await expect(panel.getByTestId("recommended-tab-top")).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByTestId("sr-uncalibrated")).toHaveText("не откалиброван");
  const rows = panel.getByTestId("top-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute("data-symbol", "ETHUSDT");
  await expect(rows.first().getByTestId("top-side")).toHaveText("▼");
  await expect(rows.first().getByTestId("top-signal")).toHaveText("⚡ Импульс");
  await expect(rows.first().getByTestId("top-expectancy")).toHaveText("—");

  await rows.first().getByTestId("top-sr").hover();
  const breakdown = panel.getByTestId("sr-breakdown");
  await expect(breakdown).toContainText("по сигналу");
  await expect(breakdown.getByTestId("sr-penalty-chop")).toContainText("−10");
  await expect(breakdown.getByTestId("sr-component-act")).toContainText("нет данных");

  await rows.first().click();
  await expect(page.getByTestId("symbol")).toHaveText("ETHUSDT");
  await expect(page.getByTestId("context-beta")).toHaveText("β 1.37");
  await expect(panel).toBeVisible();
});
