import { expect, test, type Page } from "@playwright/test";
import { makeCandles, mockBackend } from "./support/backend";

const chart = (page: Page) => page.getByTestId("candle-chart");

test("big-trade tape: merged prints above the threshold, newest on top; 5 thresholds and more are circles on the chart", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect.poll(() => backend.messages.some((m) => m.params.includes("btcusdt@aggTrade"))).toBe(true);
  const tape = page.getByTestId("trade-tape");
  await expect(tape).toBeVisible();
  // synthetic candles carry no turnover the threshold could follow above 10 000
  await expect(page.getByTestId("trade-tape-threshold")).toHaveAttribute("data-threshold", "10000");

  const t0 = makeCandles("5m", 1)[0].t + 1_000;
  let id = 1;
  const trade = (T: number, q: string, m: boolean, p = "45000") => {
    const f = id;
    id += 2;
    return { e: "aggTrade", E: T, a: f, s: "BTCUSDT", p, q, f, l: f + 1, T, m };
  };
  backend.push(trade(t0, "0.1", false)); // 4 500: below
  backend.push(trade(t0 + 2_000, "0.15", true)); // 6 750 sell
  backend.push(trade(t0 + 2_060, "0.1", true, "44990")); // + 4 499 within 100 ms: 11 249 sell
  backend.push(trade(t0 + 4_000, "2", false)); // 90 000 buy: ≥ 5 × 10 000, a circle

  const rows = page.getByTestId("tape-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("data-side", "buy");
  await expect(rows.nth(0)).toHaveAttribute("data-usdt", "90000");
  await expect(rows.nth(0)).toContainText("90K");
  await expect(rows.nth(1)).toHaveAttribute("data-side", "sell");
  await expect(rows.nth(1)).toHaveAttribute("data-usdt", "11249");
  await expect(chart(page)).toHaveAttribute("data-tape-bubbles", "buy:45000:90000");

  // collapsible, and stays collapsed after a reload
  await page.getByTestId("trade-tape-toggle").click();
  await expect(page.getByTestId("trade-tape-rows")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("trade-tape")).toHaveAttribute("data-collapsed", "1");
});

test("context strip: BTC and ETH price with 5m / 1h change; a click opens the symbol", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 }); // PRD §4: on a narrower window ETH gives way first
  const backend = await mockBackend(page, { assets: true });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  const btc = page.getByTestId("context-BTCUSDT");
  const eth = page.getByTestId("context-ETHUSDT");
  await expect(btc.getByTestId("context-price")).toHaveText("2000");
  await expect(eth.getByTestId("context-price")).toHaveText("1000");
  // the stand-in has no 5m history; the 1h change is measured on the loaded 1m candles
  await expect(btc.getByTestId("context-5m")).toHaveText("—");
  await expect(btc.getByTestId("context-1h")).toHaveText(/^[+-]?\d+\.\d\d%$/);
  expect(backend.contextKlines).toEqual(expect.arrayContaining(["BTCUSDT", "ETHUSDT"]));

  await eth.click();
  await expect(chart(page)).toHaveAttribute("data-key", "ETHUSDT|5m");
  await btc.click();
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
});
