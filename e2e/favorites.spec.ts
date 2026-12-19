import { expect, test, type Page } from "@playwright/test";
import { mockBackend } from "./support/backend";

// Three liquid symbols in the list (the shared backend has two), so a drag has somewhere to go
const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];

async function setup(page: Page) {
  const backend = await mockBackend(page, { assets: true });
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: SYMBOLS.map((symbol) => ({ symbol, tickSize: "0.10", pricePrecision: 2 })), tickers: [] } }),
  );
  await page.route("**/api/stream", (route) => {
    const tickers = SYMBOLS.map((symbol, i) => ({ symbol, last: 100 * (3 - i), change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1) }));
    const body = `retry: 1000\nevent: snapshot\ndata: ${JSON.stringify({ ts: Date.now(), tickers })}\n\n`;
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  return backend;
}

const row = (page: Page, symbol: string) => page.locator(`[data-testid="asset-row"][data-symbol="${symbol}"]`);
const rows = (page: Page) => page.getByTestId("asset-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.symbol));
const favoritesTab = (page: Page) => page.getByRole("tab", { name: /Избранное/ });

test("★ and `S` star symbols; the «Избранное» tab lists them in order and survives a reload", async ({ page }) => {
  const backend = await setup(page);
  await page.goto("/");
  await expect.poll(() => rows(page)).toEqual(SYMBOLS);

  await row(page, "SOLUSDT").getByTestId("favorite-star").click();
  await expect(page.getByTestId("symbol")).toHaveText("BTCUSDT"); // the star does not open the symbol
  await page.getByTestId("symbol").click(); // focus somewhere neutral
  await page.keyboard.press("s"); // the active symbol, BTC
  await expect(row(page, "BTCUSDT")).toHaveAttribute("data-favorite", "true");
  await expect.poll(() => backend.settingsPuts.at(-1)?.favorites).toEqual(["SOLUSDT", "BTCUSDT"]);

  await favoritesTab(page).click();
  await expect.poll(() => rows(page)).toEqual(["SOLUSDT", "BTCUSDT"]);

  await page.reload();
  await expect(favoritesTab(page)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => rows(page)).toEqual(["SOLUSDT", "BTCUSDT"]);

  await page.keyboard.press("s"); // unstar BTC again
  await expect.poll(() => rows(page)).toEqual(["SOLUSDT"]);
});

test("drag reorders the favorites and the order is saved", async ({ page }) => {
  const backend = await setup(page);
  await page.goto("/");
  await expect.poll(() => rows(page)).toEqual(SYMBOLS);
  for (const s of SYMBOLS) await row(page, s).getByTestId("favorite-star").click();
  await favoritesTab(page).click();
  await expect.poll(() => rows(page)).toEqual(SYMBOLS);

  await row(page, "SOLUSDT").dragTo(row(page, "BTCUSDT"));
  await expect.poll(() => rows(page)).toEqual(["SOLUSDT", "BTCUSDT", "ETHUSDT"]);
  await expect.poll(() => backend.settingsPuts.at(-1)?.favorites).toEqual(["SOLUSDT", "BTCUSDT", "ETHUSDT"]);
});

test("export, clear, import: the same list comes back", async ({ page }) => {
  await setup(page);
  await page.goto("/");
  await expect.poll(() => rows(page)).toEqual(SYMBOLS);
  await row(page, "ETHUSDT").getByTestId("favorite-star").click();
  await row(page, "SOLUSDT").getByTestId("favorite-star").click();
  await favoritesTab(page).click();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Экспорт" }).click();
  const file = await (await download).path();
  expect((await download).suggestedFilename()).toBe("favorites.json");

  for (const s of ["ETHUSDT", "SOLUSDT"]) await row(page, s).getByTestId("favorite-star").click();
  await expect(page.getByTestId("asset-empty")).toContainText("Избранного пока нет");

  await page.getByTestId("favorites-file").setInputFiles(file);
  await expect(page.getByTestId("favorites-import-note")).toHaveText("Импортировано: 2");
  await expect.poll(() => rows(page)).toEqual(["ETHUSDT", "SOLUSDT"]);
});
