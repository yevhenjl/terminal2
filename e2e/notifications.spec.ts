import { expect, test, type Page } from "@playwright/test";
import { makeHint } from "../lib/hints/rules";
import { defaultSettings } from "../lib/settings/schema";
import type { Signal } from "../lib/types";
import { mockBackend } from "./support/backend";
import { installNotifyRecorders, notificationTitles as notifications, tonesPlayed as tones } from "./support/notify-recorders";

// Ticket 14 acceptance: a new Signal reaches the trader as a browser notification only while the tab is not
// focused; its sound plays only after the first click and `M` mutes it; the filters (favorites only, Breakout
// Strength ≥ 70, Impulse always) hold. The stream is a scripted `/api/stream`: every reconnect of the page's
// EventSource waits for the test to release the next batch of `signal` events.
//
// The browser's Notification API, `document.hasFocus()` and Web Audio are recorders (support/notify-recorders.ts).

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const tickers = SYMBOLS.map((symbol, i) => ({ symbol, last: 100 * (3 - i), change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1) }));
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** `/api/stream`: a quiet snapshot first; each reconnect then waits for `release(signals)` and sends them. */
async function scriptedStream(page: Page) {
  const waiting: ((signals: Signal[]) => void)[] = [];
  const pending: Signal[][] = [];
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    const n = connections++;
    let body = `retry: 200\n${sse("snapshot", { ts: Date.now(), tickers, impulses: [] })}`;
    if (n > 0) {
      const signals = pending.shift() ?? (await new Promise<Signal[]>((resolve) => waiting.push(resolve)));
      for (const signal of signals) body += sse("signal", { ts: Date.now(), signal });
    }
    await route.fulfill({ status: 200, contentType: "text/event-stream", body }).catch(() => {});
  });
  return {
    /** The batch released last has been sent in full: the page's EventSource is back, waiting for the next one. */
    delivered: () => waiting.length > 0,
    release(signals: Signal[]) {
      const resolve = waiting.shift();
      if (resolve) resolve(signals);
      else pending.push(signals);
    },
  };
}

let seq = 0;
const impulse = (symbol: string, side: Signal["side"] = "long"): Signal => ({
  id: `impulse5m-${symbol}-${side}-${++seq}`, ts: Date.now(), symbol, kind: "impulse5m", side, movePct: side === "long" ? 5.5 : -5.5,
});
const breakout = (symbol: string, side: Signal["side"], strength: number, sr?: number): Signal => ({
  id: `breakout15m-${symbol}-${side}-${++seq}`, ts: Date.now(), symbol, kind: "breakout15m", side, state: "breaking", level: 100, strength,
  ...(sr !== undefined && { sr }),
});

const LONG = [660, 990];
const SHORT = [990, 660];
const IMPULSE = [1320, 1320, 1320];

test("notification only when unfocused, sound only after the first click, M mutes, filters hold", async ({ page }) => {
  await installNotifyRecorders(page);
  const backend = await mockBackend(page, {
    assets: true,
    settings: {
      favorites: ["SOLUSDT", "ETHUSDT"], notify: { ...defaultSettings().notify, favoritesOnly: true },
      // the scripted market socket is silent: the stale-data Hint (H16) would add its own tones
      hints: { H16: { enabled: true, sound: false, minSeverity: "info" } },
    },
  });
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: SYMBOLS.map((symbol) => ({ symbol, tickSize: "0.01", pricePrecision: 2 })), tickers: [] } }),
  );
  const stream = await scriptedStream(page);
  await page.goto("/");
  await expect(page.locator('[data-testid="asset-row"][data-symbol="SOLUSDT"]')).toBeVisible();

  // The permission is never asked on load (step 6 asks it from the gear); here it is granted as if from earlier
  expect(await page.evaluate(() => window.__permissionRequests)).toBe(0);
  await page.evaluate(() => { (Notification as unknown as { permission: string }).permission = "granted"; });

  // 1. Tab not focused, nothing clicked yet: the Impulse of a favorite is notified, but silently
  stream.release([impulse("SOLUSDT")]);
  await expect.poll(() => notifications(page)).toEqual(["SOLUSDT ▲"]);
  expect(await tones(page)).toEqual([]);

  // 2. After a click: a Breakout with SR 60 < 70 stays silent however strong it is, so does one of a non-favorite;
  //    SR 80 of a favorite is notified with the short sound, however weak the Breakout. The click focuses nothing
  //    (focus is the recorder's flag).
  await page.getByTestId("main-chart").click({ position: { x: 5, y: 5 } });
  stream.release([breakout("ETHUSDT", "short", 95, 60), breakout("BTCUSDT", "long", 95, 95), breakout("ETHUSDT", "short", 40, 80)]);
  await expect.poll(() => notifications(page)).toEqual(["SOLUSDT ▲", "ETHUSDT ▼"]);
  await expect.poll(() => tones(page)).toEqual(SHORT);

  // 3. Tab focused: sound (long Breakout, then Impulse), no notification
  await page.evaluate(() => { window.__focused = true; });
  stream.release([breakout("SOLUSDT", "long", 70), impulse("ETHUSDT", "short")]);
  await expect.poll(() => tones(page)).toEqual([...SHORT, ...LONG, ...IMPULSE]);
  expect(await notifications(page)).toHaveLength(2);

  // 4. `M` mutes (saved in the settings, shown in the top bar): a new Impulse makes no sound
  await page.locator("body").press("m");
  await expect(page.getByTestId("sound-toggle")).toHaveAttribute("data-sound", "off");
  expect(backend.settingsPuts.at(-1)?.notify?.sound).toBe(false); // saved on the server, so it survives a reload
  stream.release([impulse("SOLUSDT", "short")]);
  await expect.poll(() => stream.delivered()).toBe(true); // the signal reached the page
  await page.waitForTimeout(300);
  expect(await tones(page)).toEqual([...SHORT, ...LONG, ...IMPULSE]);

  // 5. `M` again: sound is back
  await page.locator("body").press("m");
  await expect(page.getByTestId("sound-toggle")).toHaveAttribute("data-sound", "on");
  expect(backend.settingsPuts.at(-1)?.notify?.sound).toBe(true);
  stream.release([impulse("SOLUSDT")]);
  await expect.poll(() => tones(page)).toEqual([...SHORT, ...LONG, ...IMPULSE, ...IMPULSE]);

  // 6. The permission is asked from the gear panel's button, once, and only then
  await page.evaluate(() => { (Notification as unknown as { permission: string }).permission = "default"; });
  expect(await page.evaluate(() => window.__permissionRequests)).toBe(0);
  await page.getByTestId("settings-button").click();
  const notify = page.getByTestId("notify-settings");
  await expect(notify.getByTestId("notify-permission")).toHaveAttribute("data-permission", "default");
  await notify.getByRole("button", { name: "Разрешить" }).click();
  await expect(notify.getByTestId("notify-permission")).toHaveAttribute("data-permission", "granted");
  expect(await page.evaluate(() => window.__permissionRequests)).toBe(1);
});

test("a pump of another coin at a 4h level (H28): card, sound and notification on any chart; a click on the card opens the coin", async ({ page }) => {
  await installNotifyRecorders(page, "granted");
  await mockBackend(page, { assets: true, settings: { hints: { H16: { enabled: false, sound: false, minSeverity: "info" } } } });
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: SYMBOLS.map((symbol) => ({ symbol, tickSize: "0.01", pricePrecision: 2 })), tickers: [] } }),
  );
  let send = () => {};
  const asked = new Promise<void>((resolve) => { send = resolve; });
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    let body = `retry: 200\n${sse("snapshot", { ts: Date.now(), tickers, impulses: [] })}`;
    if (connections++ > 0) {
      await asked;
      const hint = makeHint({
        ruleId: "H28", ts: Date.now(), symbol: "SOLUSDT", tf: "5m", eventId: "pump",
        payload: { symbol: "SOLUSDT", level: "zone", tf: "4h", from: 190.5, to: 192, s: 7, price: 190.6, pct: 5.4, beyond: 0 },
      });
      body = `retry: 600000\n${sse("snapshot", { ts: Date.now(), tickers, impulses: [] })}${sse("hint", { ts: Date.now(), hints: [hint] })}`;
    }
    await route.fulfill({ status: 200, contentType: "text/event-stream", body }).catch(() => {});
  });
  await page.goto("/");
  const chart = page.getByTestId("candle-chart");
  await expect(chart).toHaveAttribute("data-key", "BTCUSDT|5m");
  await page.getByTestId("main-chart").click({ position: { x: 5, y: 5 } }); // unlocks the sound
  send();
  const card = page.locator('[data-testid="hint-toast"][data-rule="H28"]');
  await expect(card).toHaveText(/Памп SOLUSDT дошёл до зоны 4ч 190\.5–192 \(сила 7\)/);
  await expect.poll(() => notifications(page)).toEqual(["SOLUSDT"]);
  await expect.poll(async () => (await tones(page)).length).toBeGreaterThan(0);
  await card.click();
  await expect(chart).toHaveAttribute("data-key", "SOLUSDT|5m");
});

test("a coin that fell with BTC (H34): card with the take, the stop and the history, sound and notification on any chart; a click opens the coin", async ({ page }) => {
  await installNotifyRecorders(page, "granted");
  await mockBackend(page, { assets: true, settings: { hints: { H16: { enabled: false, sound: false, minSeverity: "info" } } } });
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: SYMBOLS.map((symbol) => ({ symbol, tickSize: "0.01", pricePrecision: 2 })), tickers: [] } }),
  );
  let send = () => {};
  const asked = new Promise<void>((resolve) => { send = resolve; });
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    let body = `retry: 200\n${sse("snapshot", { ts: Date.now(), tickers, impulses: [] })}`;
    if (connections++ > 0) {
      await asked;
      const ts = Date.now();
      const hint = makeHint({
        ruleId: "H34", ts, symbol: "SOLUSDT", tf: "5m", eventId: "fall",
        payload: { symbol: "SOLUSDT", side: "long", pct: -2.64, price: 185.1, take: 190.12, stop: 170.05, coins: 3 },
      });
      body = `retry: 600000\n${sse("snapshot", { ts, tickers, impulses: [] })}${sse("hint", { ts, hints: [hint] })}`;
    }
    await route.fulfill({ status: 200, contentType: "text/event-stream", body }).catch(() => {});
  });
  await page.goto("/");
  const chart = page.getByTestId("candle-chart");
  await expect(chart).toHaveAttribute("data-key", "BTCUSDT|5m");
  await page.getByTestId("main-chart").click({ position: { x: 5, y: 5 } }); // unlocks the sound
  send();
  const card = page.locator('[data-testid="hint-toast"][data-rule="H34"]');
  await expect(card).toContainText("SOLUSDT -2.6% за минуту с BTC: вход сейчас, тейк 190.12, 10 мин");
  await expect(card).toContainText("Стоп 170.05. На истории в среднем +0.5%");
  await expect.poll(() => notifications(page)).toEqual(["SOLUSDT"]);
  await expect.poll(async () => (await tones(page)).length).toBeGreaterThan(0);
  await card.click();
  await expect(chart).toHaveAttribute("data-key", "SOLUSDT|5m");
});

test("10% within an hour (H33): the row «1ч» on the Impulse tab, a card and a notification on any chart, no sound; both open the coin", async ({ page }) => {
  await installNotifyRecorders(page, "granted");
  await mockBackend(page, { assets: true, settings: { hints: { H16: { enabled: false, sound: false, minSeverity: "info" } } } });
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: SYMBOLS.map((symbol) => ({ symbol, tickSize: "0.01", pricePrecision: 2 })), tickers: [] } }),
  );
  let send = () => {};
  const asked = new Promise<void>((resolve) => { send = resolve; });
  let connections = 0;
  await page.route("**/api/stream", async (route) => {
    let body = `retry: 200\n${sse("snapshot", { ts: Date.now(), tickers, impulses: [] })}`;
    if (connections++ > 0) {
      await asked;
      const ts = Date.now();
      const move = { id: "m", symbol: "SOLUSDT", side: "long", state: "active", m60Pct: 10.2, since: ts, tailSince: null, oiChg15mPct: 3.1 };
      const hint = makeHint({ ruleId: "H33", ts, symbol: "SOLUSDT", tf: "5m", eventId: "m", payload: { symbol: "SOLUSDT", side: "long", pct: 10.2 } });
      body = `retry: 600000\n${sse("snapshot", { ts, tickers, impulses: [], hourMoves: [move] })}${sse("hint", { ts, hints: [hint] })}`;
    }
    await route.fulfill({ status: 200, contentType: "text/event-stream", body }).catch(() => {});
  });
  await page.goto("/");
  const chart = page.getByTestId("candle-chart");
  await expect(chart).toHaveAttribute("data-key", "BTCUSDT|5m");
  await page.getByTestId("main-chart").click({ position: { x: 5, y: 5 } }); // unlocks the sound
  send();
  const card = page.locator('[data-testid="hint-toast"][data-rule="H33"]');
  await expect(card).toHaveText(/SOLUSDT: \+10\.2% за час/);
  await expect.poll(() => notifications(page)).toEqual(["SOLUSDT"]);
  expect(await tones(page)).toEqual([]);
  await expect(page.getByTestId("recommended-count")).toHaveText("1");
  await page.keyboard.press("r");
  await page.getByTestId("recommended-tab-impulse").click();
  const row = page.getByTestId("hour-move-row");
  await expect(row).toContainText("1ч SOL");
  await expect(row).toContainText("+10.20%");
  await row.click();
  await expect(chart).toHaveAttribute("data-key", "SOLUSDT|5m");
});
