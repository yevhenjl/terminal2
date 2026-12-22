import { expect, test } from "@playwright/test";
import { mockBackend } from "./support/backend";

// PRD §15, first paint of the chart: its candles are asked for while the page's scripts and styles are still loading

test("the chart's candles are requested before the page's scripts and stylesheet are there, and used by the page", async ({ page }) => {
  const backend = await mockBackend(page, { settings: { lastSymbol: "ETHUSDT", defaultTf: "15m" } });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/_next\/static\/.*\.(js|css)/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect.poll(() => backend.klinesRequests).toEqual([{ tf: "15m", limit: 1000 }]);
  await expect(page.getByTestId("candle-chart")).toHaveCount(0);

  release();
  await expect(page.getByTestId("candle-chart")).toHaveAttribute("data-key", "ETHUSDT|15m");
  await expect(page.getByTestId("candle-chart")).toHaveAttribute("data-bars", "300");
  // React's strict mode (dev server) mounts the chart twice and drops the first one: that one took the early answer, the
  // second asked for itself. Without the hand-over there would be three
  expect(backend.klinesRequests).toHaveLength(2);
});
