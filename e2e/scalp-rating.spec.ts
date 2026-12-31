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

test("the furthest-moving coins for the costs come first, a pack of Breakouts is one line, a time without prices is told of", async ({ page }) => {
  await mockBackend(page, { assets: true });
  const now = Date.now();
  const cost = (costRatio: number) => ({ features: { ...features, costRatio, natr5: 0.12 / costRatio } });
  const candle = Math.floor(now / 900_000) * 900_000;
  const breakout = (symbol: string, state: string, stateSince: number) => ({
    id: symbol, symbol, side: "long", state, level: 100, price: 101, distPct: 1, distAtr: 0.5, rvol: 3, oiChg3Pct: 1, strength: 60, overheated: false, since: stateSince, stateSince,
  });
  await page.route("**/api/health", (route) => route.fulfill({ json: {
    time: now, rest: { status: "ok", retryAfterSec: 0, resumeAt: null }, clock: { offsetMs: 0, warning: false }, warnings: [],
    screener: { gaps: [{ from: now - 40 * 60_000, to: now - 10 * 60_000 }] },
  } }));
  await page.route("**/api/stream", (route) => route.fulfill({
    status: 200, contentType: "text/event-stream",
    body: "retry: 60000\n" + sse("snapshot", {
      ts: now, tickers: [{ symbol: "BTCUSDT", last: 1000, change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 }], impulses: [], warmup: { ready: 2, total: 2 },
      breakouts: [...["AAVEUSDT", "LINKUSDT", "INJUSDT", "UNIUSDT", "OPUSDT"].map((s) => breakout(s, "confirmed", candle + 400)), breakout("YBUSDT", "breaking", now - 60_000)],
      rating: rating([
        row("BTCUSDT", 1, 70, { ...cost(1.1), sideSince: now - 100 * 60_000, sideFlips: 1 }),
        row("ETHUSDT", 2, 60, { ...cost(0.2), side: "short", sideSince: now - 5 * 60_000, sideFlips: 6 }),
      ]),
    }),
  }));
  await page.goto("/");
  await expect(page.getByTestId("gap-banner")).toContainText("30 мин");
  await page.locator("body").press("r");
  const panel = page.getByTestId("recommended-panel");
  const symbols = () => panel.getByTestId("top-row").evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.symbol));
  await expect(panel.getByTestId("top-move").first()).toHaveText("5.0×");
  expect(await symbols()).toEqual(["ETHUSDT", "BTCUSDT"]);
  await expect(panel.getByTestId("top-side").first()).toHaveAttribute("title", /держится 5 мин, смен за 4 ч: 6/);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/top.png` });
  await panel.getByTestId("top-order-sr").click();
  expect(await symbols()).toEqual(["BTCUSDT", "ETHUSDT"]);
  await panel.getByTestId("recommended-tab-breakoutLong").click();
  await expect(panel.getByTestId("breakout-row")).toHaveCount(1);
  await expect(panel.getByTestId("breakout-pack")).toContainText("5 монет вместе");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pack.png` });
  await panel.getByTestId("breakout-pack").click();
  await expect(panel.getByTestId("breakout-row")).toHaveCount(6);
});
