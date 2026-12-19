import { expect, test, type Page } from "@playwright/test";
import { makeCandles, mockBackend } from "./support/backend";

// PRD §5 «VWAP»: session VWAP from 00:00 UTC with σ bands and the anchored VWAP, both over 1m candles, `V` toggle,
// `Alt+Shift+click` anchor

const chart = (page: Page) => page.getByTestId("candle-chart");
const num = async (page: Page, attr: string) => Number(await chart(page).getAttribute(attr));
const TICK = 0.1;

/**
 * The mock never streams klines, so a 5m candle that opens while a test runs exists in the 1m data but not on the chart
 * (and the last closed 5m candle moves on). Tests that compare across that moment wait until they are clear of it.
 */
async function awayFromFiveMinuteBoundary(page: Page, needMs = 40_000) {
  const left = 300_000 - (Date.now() % 300_000);
  if (left < needMs) await page.waitForTimeout(left + 1000);
}

/** The PRD formula written out over the served 1m candles from `fromT` up to the one opening at `lastT`. */
function handVwap(fromT: number, lastT: number) {
  const ks = makeCandles("1m", 1500, lastT + 1).filter((k) => k.t >= fromT);
  const tp = ks.map((k) => (k.h + k.l + k.c) / 3);
  const w = ks.reduce((s, k) => s + k.v, 0);
  const vwap = ks.reduce((s, k, i) => s + tp[i] * k.v, 0) / w;
  const sigma = Math.sqrt(ks.reduce((s, k, i) => s + k.v * (tp[i] - vwap) ** 2, 0) / w);
  return { vwap, sigma };
}

test("V shows the session VWAP with its bands, equal to the hand calculation, and the choice is saved", async ({ page }) => {
  const backend = await mockBackend(page, { initialBars: 1500 });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-vwap", "off");
  await expect(page.getByTestId("vwap-legend")).toHaveCount(0);
  // nothing is loaded while VWAP is off
  expect(backend.klinesRequests.filter((r) => r.tf === "1m")).toHaveLength(0);

  await page.keyboard.press("v");
  await expect(chart(page)).toHaveAttribute("data-vwap", "on");
  await expect(page.getByTestId("vwap-toggle")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => backend.settingsPuts.at(-1)?.vwap?.session).toBe(true);
  await expect(chart(page)).not.toHaveAttribute("data-vwap-session", "");
  expect(backend.klinesRequests.filter((r) => r.tf === "1m").every((r) => r.limit === 1500 && r.endTime === undefined)).toBe(true);
  await expect.poll(() => backend.messages.some((m) => m.params.includes("btcusdt@kline_1m"))).toBe(true);

  const lastT = await num(page, "data-vwap-session-t");
  const day = Math.floor(lastT / 86_400_000) * 86_400_000;
  const { vwap, sigma } = handVwap(day, lastT);
  expect(Math.abs((await num(page, "data-vwap-session")) - vwap)).toBeLessThan(TICK);
  const bands = ((await chart(page).getAttribute("data-vwap-bands")) ?? "").split(" ").map(Number);
  const expected = [-2.5, -2, -1, 1, 2, 2.5].map((k) => vwap + k * sigma);
  bands.forEach((b, i) => expect(Math.abs(b - expected[i])).toBeLessThan(TICK));
  await expect(page.getByTestId("vwap-legend")).toContainText("VWAP сессии");

  await page.getByTestId("vwap-toggle").click();
  await expect(chart(page)).toHaveAttribute("data-vwap", "off");
  await expect(chart(page)).toHaveAttribute("data-vwap-session", "");
  await expect.poll(() => backend.settingsPuts.at(-1)?.vwap?.session).toBe(false);
});

test("changing the timeframe does not change the VWAP and does not reload the 1m candles", async ({ page }) => {
  test.setTimeout(90_000);
  await awayFromFiveMinuteBoundary(page);
  const backend = await mockBackend(page, { initialBars: 1500, settings: { vwap: { session: true, bands: true, anchors: [] } } });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).not.toHaveAttribute("data-vwap-session", "");
  const value = await chart(page).getAttribute("data-vwap-session");
  const oneMinuteLoads = () => backend.klinesRequests.filter((r) => r.tf === "1m" && r.limit === 1500).length;
  const loadsBefore = oneMinuteLoads();

  for (const [key, tf] of [["3", "15m"], ["4", "1h"], ["1", "1m"]] as const) {
    await page.keyboard.press(key);
    await expect(chart(page)).toHaveAttribute("data-key", `BTCUSDT|${tf}`);
    await expect(chart(page)).toHaveAttribute("data-vwap-session", value!);
  }
  expect(oneMinuteLoads()).toBe(loadsBefore);
});

test("Alt+Shift+click anchors the VWAP on a candle and saves it; on empty space it returns to the Swing Leg", async ({ page }) => {
  test.setTimeout(90_000);
  await awayFromFiveMinuteBoundary(page);
  const backend = await mockBackend(page, { initialBars: 1500, settings: { vwap: { session: true, bands: false, anchors: [] } } });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-vwap-anchor", "leg");
  await expect(chart(page)).toHaveAttribute("data-vwap-bands", "");
  const legT = await chart(page).getAttribute("data-vwap-anchor-t");

  // the Fib anchor (the last closed candle) tells where a candle is on screen; wait until the zoom has settled
  let xy = "";
  await expect.poll(async () => {
    const prev = xy;
    xy = (await chart(page).getAttribute("data-fib-anchor-xy")) ?? "";
    return /^\d+,\d+$/.test(xy) && xy === prev;
  }, { intervals: [600] }).toBe(true);
  const [x, y] = xy.split(",").map(Number);
  const box = (await chart(page).boundingBox())!;
  const closed = { t: await num(page, "data-fib-anchor-t") };

  await page.keyboard.down("Alt");
  await page.keyboard.down("Shift");
  await page.mouse.click(box.x + x, box.y + y);
  await page.keyboard.up("Shift");
  await page.keyboard.up("Alt");
  await expect(chart(page)).toHaveAttribute("data-vwap-anchor", "manual");
  await expect(chart(page)).toHaveAttribute("data-vwap-anchor-t", String(closed.t));
  await expect.poll(() => backend.settingsPuts.at(-1)?.vwap?.anchors).toEqual([{ symbol: "BTCUSDT", t: closed.t }]);
  // the Fib grid stays where it was: Alt+Shift+click is the VWAP's
  await expect(chart(page)).toHaveAttribute("data-fib-anchor", "auto");

  const lastT = await num(page, "data-vwap-session-t");
  expect(Math.abs((await num(page, "data-vwap-anchored")) - handVwap(closed.t, lastT).vwap)).toBeLessThan(TICK);
  await expect(page.getByTestId("vwap-legend")).toContainText("AVWAP от свечи");

  // lightweight-charts takes a second click within 500 ms for half of a double click and reports no click
  await page.waitForTimeout(600);
  await page.keyboard.down("Alt");
  await page.keyboard.down("Shift");
  await page.mouse.click(box.x + 20, box.y + 8);
  await page.keyboard.up("Shift");
  await page.keyboard.up("Alt");
  await expect(chart(page)).toHaveAttribute("data-vwap-anchor", "leg");
  await expect(chart(page)).toHaveAttribute("data-vwap-anchor-t", legT!);
  await expect.poll(() => backend.settingsPuts.at(-1)?.vwap?.anchors).toEqual([]);
});
