import { expect, test, type Page } from "@playwright/test";
import { mockBackend } from "./support/backend";
import { mockSettings } from "./support/settings";

// PRD §4: the layout is made for 1440×900 and up, without scrolling. `toBeInViewport` at ratio 1 also fails for an
// element cut by its container, so it catches both a header wider than the window and one that clips its own parts.

const PANEL_BUTTONS = ["connection", "sound-toggle", "hints-button", "settings-button"];
const whole = async (page: Page, ids: string[]) => {
  for (const id of ids) await expect(page.getByTestId(id), id).toBeInViewport({ ratio: 1 });
};

test("at 1440 px the whole header is on screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSettings(page);
  await page.goto("/"); // the recordings: live price, funding, book imbalance, BTC and ETH
  await expect(page.getByTestId("book-imbalance")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("mark-price")).not.toHaveText("—");
  await expect(page.getByTestId("context-ETHUSDT").getByTestId("context-price")).not.toHaveText("—");
  await whole(page, [
    "symbol", "tf-switcher", "last-price", "change-24h", "mark-price", "funding", "funding-timer",
    "fib-toggle", "fib-anchor-toggle", "vwap-toggle", "book-toggle", "heatmap-toggle", "htf-levels", "book-imbalance",
    "context-beta", "context-BTCUSDT", "context-ETHUSDT", ...PANEL_BUTTONS,
  ]);
  expect((await page.getByTestId("top-bar").boundingBox())?.height).toBe(48);
});

test("a long symbol and the clock warning push out the context strip, never the buttons", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockBackend(page, { assets: true, settings: { lastSymbol: "1000000MOGUSDT" } });
  await page.route("**/api/time", (route) => route.fulfill({ json: { exchangeTime: Date.now() + 2500 } }));
  await page.goto("/");
  await expect(page.getByTestId("clock-warning")).toBeVisible();
  await whole(page, ["symbol", "htf-levels", "clock-warning", ...PANEL_BUTTONS]);
  await page.setViewportSize({ width: 1024, height: 768 });
  await whole(page, PANEL_BUTTONS);
  await page.getByTestId("hints-button").click();
  await expect(page.getByTestId("hints-button")).toHaveAttribute("aria-pressed", "true");
});
