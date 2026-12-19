import { expect, test, type Page } from "@playwright/test";
import { defaultSettings } from "../lib/settings/schema";
import type { Signal } from "../lib/types";
import { mockBackend } from "./support/backend";

// Ticket 14 acceptance: a new Signal reaches the trader as a browser notification only while the tab is not
// focused; its sound plays only after the first click and `M` mutes it; the filters (favorites only, Breakout
// Strength ≥ 70, Impulse always) hold. The stream is a scripted `/api/stream`: every reconnect of the page's
// EventSource waits for the test to release the next batch of `signal` events.
//
// The browser's Notification API, `document.hasFocus()` and Web Audio are replaced before the page loads with
// recorders, so the test sees what would have been shown and played (headless Chromium has neither a
// notification centre nor speakers, and its focus does not follow the test).

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const tickers = SYMBOLS.map((symbol, i) => ({ symbol, last: 100 * (3 - i), change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1) }));
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

declare global {
  interface Window {
    __focused: boolean;
    __notifications: { title: string; body: string; tag: string }[];
    __permissionRequests: number;
    __tones: number[];
  }
}

async function installRecorders(page: Page) {
  await page.addInitScript(() => {
    window.__focused = false;
    window.__notifications = [];
    window.__permissionRequests = 0;
    window.__tones = [];
    document.hasFocus = () => window.__focused;
    class FakeNotification {
      static permission: NotificationPermission = "default";
      static requestPermission() {
        window.__permissionRequests++;
        FakeNotification.permission = "granted";
        return Promise.resolve(FakeNotification.permission);
      }
      onclick: (() => void) | null = null;
      constructor(title: string, options: { body: string; tag: string }) {
        window.__notifications.push({ title, body: options.body, tag: options.tag });
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true, writable: true });
    const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} });
    class FakeAudioContext {
      currentTime = 0;
      state = "running";
      destination = {};
      resume() { return Promise.resolve(); }
      createOscillator() {
        const frequency = param();
        return { type: "sine", frequency, connect() {}, start: () => window.__tones.push(frequency.value), stop() {} };
      }
      createGain() { return { gain: param(), connect() {} }; }
    }
    Object.defineProperty(window, "AudioContext", { value: FakeAudioContext, configurable: true, writable: true });
  });
}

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
const breakout = (symbol: string, side: Signal["side"], strength: number): Signal => ({
  id: `breakout15m-${symbol}-${side}-${++seq}`, ts: Date.now(), symbol, kind: "breakout15m", side, state: "breaking", level: 100, strength,
});

const notifications = (page: Page) => page.evaluate(() => window.__notifications.map((n) => n.title));
const tones = (page: Page) => page.evaluate(() => [...window.__tones]);
const LONG = [660, 990];
const SHORT = [990, 660];
const IMPULSE = [1320, 1320, 1320];

test("notification only when unfocused, sound only after the first click, M mutes, filters hold", async ({ page }) => {
  await installRecorders(page);
  const backend = await mockBackend(page, {
    assets: true,
    settings: { favorites: ["SOLUSDT", "ETHUSDT"], notify: { ...defaultSettings().notify, favoritesOnly: true } },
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

  // 2. After a click: a weak Breakout (60 < 70) and a strong one of a non-favorite stay silent; a strong one of a
  //    favorite is notified with the short sound. The click focuses nothing (focus is the recorder's flag).
  await page.getByTestId("main-chart").click({ position: { x: 5, y: 5 } });
  stream.release([breakout("ETHUSDT", "short", 60), breakout("BTCUSDT", "long", 95), breakout("ETHUSDT", "short", 80)]);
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
