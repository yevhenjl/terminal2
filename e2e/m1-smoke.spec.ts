import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { prepareDevServer, startDevServer, stopDevServer } from "./support/dev-server";
import { installNotifyRecorders, notificationTitles, tonesPlayed } from "./support/notify-recorders";
import { writePumpedRecording } from "./support/pumped-recording";

// M1 acceptance smoke (ticket 15): the whole stack on fixtures, with no mocks of our own API. A dev server of its
// own replays the committed recording with a synthetic SOLUSDT pump spliced in (see pumped-recording.ts), so
// the real screener raises real Impulse Signals; its SQLite file is a temporary one, so favorites and the sound
// switch go through the real settings store.
//
// Only what headless Chromium cannot do is replaced: Notification, `document.hasFocus()` and Web Audio become
// recorders (support/notify-recorders.ts), so the test sees what would have been shown and played.

const IMPULSE_TONE = [1320, 1320, 1320];
const assetRow = (page: Page, symbol: string) => page.locator(`[data-testid="asset-row"][data-symbol="${symbol}"]`);
const listed = (page: Page) => page.getByTestId("asset-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.symbol));

test("M1 smoke on fixtures: chart, asset list, «Рекомендуемые» and notifications on the real stack", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  const setup = await prepareDevServer();
  // The screener starts its replay when the server boots, and the replay does not loop: at ×5 the 31-minute
  // recording lasts ~6 minutes, far longer than the dev compile plus the walk below. SOLUSDT steps up 3% every
  // 20 recorded seconds (4 s of real time), so a new Impulse Signal reaches the page whenever it connects.
  const recording = writePumpedRecording(join(setup.dir, "recording.jsonl"), {
    symbol: "SOLUSDT", startMs: 20_000, stepMs: 20_000, stepPct: 3,
  });
  const server = await startDevServer(setup, { FIXTURES_FILE: recording, FIXTURES_SPEED: "5" });
  try {
    await installNotifyRecorders(page, "granted");
    await page.goto(setup.origin);

    // Chart: the recorded BTCUSDT history and its live replay, both panes with their legends
    await expect(page).toHaveTitle("Scalp Terminal");
    await expect(page.getByTestId("symbol")).toHaveText("BTCUSDT");
    await expect(page.getByTestId("connection")).toHaveText(/Связь есть/);
    await expect(page.getByTestId("candle-chart").locator("canvas").first()).toBeVisible();
    await expect(page.getByTestId("last-price")).toHaveText(/^\d+(\.\d+)?$/);
    await expect(page.getByTestId("volume-value")).toHaveText(/\d/);
    await expect(page.getByTestId("oi-legend")).toBeVisible();
    await expect(page.getByTestId("rest-banner")).toHaveCount(0);
    await page.getByTestId("tf-15m").click();
    await expect(page.getByTestId("tf-15m")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("tf-5m").click();
    await expect(page.getByTestId("tf-5m")).toHaveAttribute("aria-pressed", "true");

    // Asset list: the recorded whole-market feed; search with the keyboard layout fixed («ыщд» → «sol»)
    await expect(assetRow(page, "ETHUSDT")).toBeVisible();
    expect(await listed(page)).toEqual(expect.arrayContaining(["BTCUSDT", "ETHUSDT", "SOLUSDT"]));
    const search = page.getByRole("searchbox", { name: "Поиск" });
    await search.fill("ыщд");
    await expect.poll(() => listed(page)).toEqual(["SOLUSDT"]);
    await search.fill("");
    await expect.poll(async () => (await listed(page)).length).toBeGreaterThan(1);

    // Favorites: ETHUSDT by its star, saved in the server's settings
    await assetRow(page, "ETHUSDT").getByTestId("favorite-star").click();
    await expect.poll(async () => (await (await fetch(`${setup.origin}/api/settings`)).json()).favorites).toEqual(["ETHUSDT"]);

    // The clicks above already let the page play sound (the browser's first-gesture rule); the tab stays
    // «not focused» for the recorder, so Signals are notified as well
    // The real screener raises the Impulse: ⚡ in the list, the counter, a notification and the Impulse sound
    await expect(assetRow(page, "SOLUSDT").getByTestId("asset-badge")).toHaveText("⚡", { timeout: 60_000 });
    await expect(page.getByTestId("recommended-count")).not.toHaveText("0");
    await expect.poll(() => notificationTitles(page), { timeout: 30_000 }).toContain("SOLUSDT ▲");
    await expect.poll(() => tonesPlayed(page).then((t) => t.slice(0, 3))).toEqual(IMPULSE_TONE);

    // «Рекомендуемые»: `R` opens the panel, on the Impulse tab a row click opens its symbol
    await page.locator("body").press("r");
    const panel = page.getByTestId("recommended-panel");
    await expect(panel).toBeVisible();
    await panel.getByTestId("recommended-tab-impulse").click();
    const row = panel.getByTestId("impulse-row").filter({ hasText: "SOL" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("▲ вверх");
    await row.click();
    await expect(page.getByTestId("symbol")).toHaveText("SOLUSDT");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    // its Hint came while another chart was open: it is in the history (its card leaves after 30 s)
    await page.locator("body").press("Shift+H");
    await expect(page.locator('[data-testid="hint-row"][data-rule="H05"]').first()).toContainText(/Импульс \+[\d.]+% за 5 мин, риск отката/);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("hint-history")).toHaveCount(0);

    // `M` mutes, and the switch is saved on the server
    await page.locator("body").press("m");
    await expect(page.getByTestId("sound-toggle")).toHaveAttribute("data-sound", "off");
    await expect.poll(async () => (await (await fetch(`${setup.origin}/api/settings`)).json()).notify.sound).toBe(false);

    // A reload keeps the favorite, the open symbol and the muted sound
    await page.reload();
    await expect(page.getByTestId("symbol")).toHaveText("SOLUSDT");
    await expect(page.getByTestId("sound-toggle")).toHaveAttribute("data-sound", "off");
    await page.getByRole("tab", { name: /Избранное/ }).click();
    await expect.poll(() => listed(page)).toEqual(["ETHUSDT"]);

    // /api/health: the screener runs, REST is not stopped, memory is reported
    const health = await (await fetch(`${setup.origin}/api/health`)).json();
    expect(health.screener.started).toBe(true);
    expect(health.rest.status).toBe("ok");
    expect(health.memory.rssMb).toBeGreaterThan(0);
  } catch (error) {
    await testInfo.attach("server.log", { path: setup.logPath, contentType: "text/plain" }).catch(() => {});
    throw error;
  } finally {
    await stopDevServer(server);
    setup.cleanup();
  }
});
