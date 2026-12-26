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
    "fib-toggle", "fib-anchor-toggle", "vwap-toggle", "book-toggle", "heatmap-toggle", "sloping-toggle", "structure-toggle", "htf-levels", "book-imbalance",
    "context-beta", "context-BTCUSDT", "context-ETHUSDT", ...PANEL_BUTTONS,
  ]);
  expect((await page.getByTestId("top-bar").boundingBox())?.height).toBe(48);
});

test("a long symbol and the clock warning push out the context strip, never the buttons", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const backend = await mockBackend(page, { assets: true, settings: { lastSymbol: "1000000MOGUSDT" } });
  await page.route("**/api/time", (route) => route.fulfill({ json: { exchangeTime: Date.now() + 2500 } }));
  await page.goto("/");
  await expect(page.getByTestId("clock-warning")).toBeVisible();
  await expect.poll(() => backend.messages.some((m) => m.params.includes("1000000mogusdt@markPrice@1s"))).toBe(true);
  backend.push({
    e: "markPriceUpdate", E: Date.now(), s: "1000000MOGUSDT", p: "0.12345678", i: "0.12345678", P: "0.12345678",
    r: "-0.00123400", T: Date.now() + 2 * 3_600_000,
  });
  backend.push({ e: "24hrTicker", E: Date.now(), s: "1000000MOGUSDT", p: "0.1", P: "123.456", c: "0.1234567" });
  // without a trade the header shows the close of a made-up candle, whose 16–18 digits change with the time of day
  backend.push({ e: "aggTrade", E: Date.now(), T: Date.now(), s: "1000000MOGUSDT", a: 1, p: "0.1234567", q: "1", f: 1, l: 1, m: false });
  await expect(page.getByTestId("mark-price")).toHaveText("0.12345678");
  await expect(page.getByTestId("change-24h")).toHaveText("+123.46%");
  await expect(page.getByTestId("last-price")).toHaveText("0.1234567");
  await whole(page, ["symbol", "funding-timer", "htf-levels", "clock-warning", ...PANEL_BUTTONS]);

  // every entry of the strip is there whole or not at all, and one that is not cannot be reached with Tab
  const entries = page.getByTestId("context-strip").locator("[data-testid=context-beta], button");
  const eth = page.getByTestId("context-ETHUSDT");
  for (const width of [1440, 1360, 1300, 1240, 1200, 1160, 1120]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(async () => {
      const cut = await entries.evaluateAll((all) => all.filter((el) => {
        const box = el.getBoundingClientRect();
        const strip = el.parentElement!.getBoundingClientRect();
        const dropped = box.top >= strip.bottom - 0.5;
        const isWhole = box.top < strip.bottom - 0.5 && box.left >= strip.left - 0.5 && box.right <= strip.right + 0.5;
        const reachable = el.tagName === "BUTTON" && getComputedStyle(el).visibility === "visible";
        return !(isWhole || dropped) || (dropped && reachable);
      }).map((el) => (el as HTMLElement).dataset.testid));
      expect(cut, `cut or reachable at ${width} px`).toEqual([]);
    }).toPass({ timeout: 5_000 });
  }
  await expect(eth).toBeHidden();
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect(eth).toBeInViewport({ ratio: 1 });
  await expect(eth).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 768 });
  await whole(page, PANEL_BUTTONS);
  await page.getByTestId("hints-button").click();
  await expect(page.getByTestId("hints-button")).toHaveAttribute("aria-pressed", "true");
});
