import { expect, test, type Page } from "@playwright/test";
import { makeCandles, mockBackend } from "./support/backend";
import { pickTf } from "./support/tf";

// «Откат импульса» (PRD §7): its switch in the settings, a grid of its own beside the Fib grid, the same on every timeframe

const chart = (page: Page) => page.getByTestId("candle-chart");

/** 43 000 → 47 300 in four minutes an hour ago, then back to about the chart's price. */
function pumped(limit: number) {
  const candles = makeCandles("1m", limit);
  const start = candles.length - 60;
  const price = (k: number) => (k < start ? 43_000 : k < start + 4 ? 43_000 + ((k - start + 1) * 4300) / 4 : k < start + 10 ? 46_500 : 45_000);
  return candles.map((c, k) => {
    const [o, close] = [price(k - 1), price(k)];
    return { ...c, o, c: close, h: Math.max(o, close), l: Math.min(o, close) };
  });
}

test("«Откат импульса»: switched on in the settings; its levels beside the Fib grid, on any timeframe; saved", async ({ page }) => {
  test.setTimeout(90_000);
  const backend = await mockBackend(page, { settings: { fibShow: true, bookShow: false }, htfCandles: { "1m": pumped } });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-pullback", "");

  await page.getByTestId("settings-button").click();
  await page.getByLabel(/^Откат импульса/).check();
  const levels = "43000>47300 0.382:45657.4 0.5:45150 0.618:44642.6";
  await expect(chart(page)).toHaveAttribute("data-pullback", levels);
  await expect(chart(page)).toHaveAttribute("data-pullback-phase", /^рывок \+10\.0% · откат 53% · 5[5-9] мин от вершины$/);
  await expect.poll(() => backend.settingsPuts.at(-1)?.impulsePullback).toBe(true);
  await page.keyboard.press("Escape");
  await expect(chart(page)).toHaveAttribute("data-fib", "on");

  const pane = (await chart(page).locator("canvas").first().boundingBox())!;
  const tooltip = page.getByTestId("line-tooltip");
  // down the pane until the tooltip of the wanted line
  const hovers = (line: RegExp) => expect(async () => {
    let found = false;
    for (let y = pane.y + 5; y < pane.y + pane.height && !found; y += 8) {
      await page.mouse.move(pane.x + pane.width * 0.93, y);
      found = line.test((await tooltip.isVisible()) ? await tooltip.innerText() : "");
    }
    expect(found).toBe(true);
  }).toPass();
  await hovers(/Откат импульса 0\.\d+: 4\d{4}(\.\d)?\s*На истории преимущества нет/);
  // the ends of the move are on the price scale only where the chart's own candles are the pumped 1m ones
  await pickTf(page, "1m");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|1m");
  await hovers(/Откат импульса, (вершина|начало хода): 4\d{4}\s*На истории преимущества нет/);

  await pickTf(page, "1h");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|1h");
  await expect(chart(page)).toHaveAttribute("data-pullback", levels);

  await page.reload();
  await expect(chart(page)).toHaveAttribute("data-pullback", levels);
  await page.getByTestId("settings-button").click();
  await page.getByLabel(/^Откат импульса/).uncheck();
  await expect(chart(page)).toHaveAttribute("data-pullback", "");
});

test("a coin without an Impulse has no grid, and the chart says so", async ({ page }) => {
  await mockBackend(page, { settings: { impulsePullback: true, bookShow: false } });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-pullback", "none");
  await expect(chart(page)).toHaveAttribute("data-pullback-phase", "");
});
