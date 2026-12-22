import { expect, test, type Page } from "@playwright/test";
import { prepareDevServer, startDevServer, stopDevServer } from "./support/dev-server";
import { mockBackend } from "./support/backend";

// Real restarts: a second dev server on its own port, build folder and database file, stopped and
// started again between two page loads. Binance and the market data are still mocked.

const symbol = (page: Page) => page.getByTestId("symbol");

test("symbol, timeframe, favorites and a gear setting survive a server restart", async ({ page }) => {
  test.setTimeout(300_000);
  const setup = await prepareDevServer();
  const { origin } = setup;
  let server = await startDevServer(setup);
  try {
    await mockBackend(page, { realSettings: true, assets: true });
    await page.goto(origin);
    await expect(symbol(page)).toHaveText("BTCUSDT");
    await expect(page.getByTestId("tf-5m")).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("tf-15m").click();
    await page.locator('[data-testid="asset-row"][data-symbol="ETHUSDT"]').click();
    await expect(symbol(page)).toHaveText("ETHUSDT");
    // Favorites in an order that is not the list's: ETH (active, by `S`), then BTC (by its star)
    await page.keyboard.press("s");
    await page.locator('[data-testid="asset-row"][data-symbol="BTCUSDT"]').getByTestId("favorite-star").click();

    await page.getByRole("button", { name: "Настройки" }).click();
    const risk = page.getByLabel("Риск на сделку, USDT");
    await risk.fill("42");
    await risk.press("Enter");
    await page.getByLabel("Фибоначчи: ориентация").selectOption("retracement");
    const spread = page.getByLabel("Спред не выше, bps");
    await spread.fill("6");
    await spread.press("Enter");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-panel")).toHaveCount(0);

    // The page has seen no failure; make sure the server really holds the values before pulling it down
    await expect.poll(async () => {
      const s = await (await fetch(`${origin}/api/settings`)).json();
      return [s.lastSymbol, s.defaultTf, s.riskUsdt, s.fibOrientation, s.srThresholds.maxSpreadBps, s.favorites];
    }).toEqual(["ETHUSDT", "15m", 42, "retracement", 6, ["ETHUSDT", "BTCUSDT"]]);

    await stopDevServer(server);
    server = await startDevServer(setup);

    // A fresh load; the dev client may also reload the old page by itself when it sees the server come back
    await page.goto(origin);
    await expect(symbol(page)).toHaveText("ETHUSDT");
    await expect(page.getByTestId("tf-15m")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("tf-5m")).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("tab", { name: /Избранное/ }).click();
    await expect.poll(() =>
      page.getByTestId("asset-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.symbol)),
    ).toEqual(["ETHUSDT", "BTCUSDT"]);

    await page.getByRole("button", { name: "Настройки" }).click();
    await expect(page.getByLabel("Риск на сделку, USDT")).toHaveValue("42");
    await expect(page.getByLabel("Фибоначчи: ориентация")).toHaveValue("retracement");
    await expect(page.getByLabel("Спред не выше, bps")).toHaveValue("6");
  } finally {
    await stopDevServer(server);
    setup.cleanup();
  }
});
