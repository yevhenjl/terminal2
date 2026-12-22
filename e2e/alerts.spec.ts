import { expect, test, type Page } from "@playwright/test";
import type { PriceAlert } from "../lib/types";
import { mockBackend } from "./support/backend";
import { installNotifyRecorders, notificationTitles, tonesPlayed } from "./support/notify-recorders";

// Ticket 34: Price Alerts on the chart. `/api/alerts` is an in-memory stand-in here; the server's half (crossing, restart,
// 5-minute repeat, latency) is unit-tested on the real one.

const ALERT_TONES = [1175, 880, 1175, 880];
const chart = (page: Page) => page.getByTestId("candle-chart");
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

interface Patch { id: string; fired?: { after: number; side: string; price: number }; price?: number }

async function mockAlerts(page: Page, alerts: PriceAlert[] = [], firings: unknown[] = []) {
  const patches: Patch[] = [];
  let n = 0;
  await page.route("**/api/alerts*", async (route) => {
    const request = route.request();
    if (request.method() === "DELETE") {
      const id = new URL(request.url()).searchParams.get("id");
      alerts.splice(alerts.findIndex((a) => a.id === id), 1);
      return route.fulfill({ status: 204 });
    }
    const body = request.postDataJSON();
    if (request.method() === "POST") {
      const alert: PriceAlert = { ...body, id: `a${++n}`, createdTs: Date.now(), active: true };
      alerts.push(alert);
      return route.fulfill({ status: 201, json: { alert } });
    }
    patches.push(body);
    const alert = alerts.find((a) => a.id === body.id)!;
    if (body.fired) Object.assign(alert, { active: alert.repeat, firedTs: Date.now() });
    else Object.assign(alert, body);
    return route.fulfill({ json: { alert } });
  });
  const tickers = ["BTCUSDT", "ETHUSDT"].map((symbol) => ({ symbol, last: 100, change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 }));
  await page.route("**/api/stream", (route) => route.fulfill({
    status: 200, contentType: "text/event-stream",
    body: `retry: 600000\n${sse("snapshot", { ts: Date.now(), tickers, alerts: alerts.filter((a) => a.active), firings })}`,
  }));
  return { alerts, patches };
}

/** The alerts drawn on the chart, `price:kind:tick|tf[:repeat]` each. */
const drawn = async (page: Page) => ((await chart(page).getAttribute("data-alerts")) ?? "").split(" ").filter(Boolean);
const priceOf = (line: string) => Number(line.split(":")[0]);

test("`A` at the cursor, right click, drag, the menu, delete", async ({ page }) => {
  await mockBackend(page);
  const server = await mockAlerts(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  const box = (await chart(page).boundingBox())!;
  const x = box.x + 200;
  const [upper, lower, middle] = [box.y + 90, box.y + 240, box.y + 160];

  // `A` outside the chart does nothing; over it, an alert at the cursor's price, a repeat of the key included once
  await page.keyboard.press("a");
  await expect.poll(async () => {
    await page.mouse.move(x, upper);
    if ((await drawn(page)).length === 0) await page.keyboard.press("a");
    return (await drawn(page)).length;
  }).toBe(1);
  const [first] = await drawn(page);
  expect(first).toMatch(/^\d+(\.\d)?:cross:tick$/);
  expect(server.alerts[0]).toMatchObject({ symbol: "BTCUSDT", kind: "cross", trigger: "tick", repeat: false, price: priceOf(first) });

  // Right click: «Алерт здесь», with the price it is about
  await page.mouse.click(x, lower, { button: "right" });
  await expect(page.getByTestId("alert-here")).toHaveText(/Алерт здесь · \d/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-here")).toHaveCount(0);
  await page.mouse.click(x, lower, { button: "right" });
  await page.getByTestId("alert-here").click();
  await expect.poll(() => drawn(page)).toHaveLength(2);
  const second = (await drawn(page))[1];
  expect(priceOf(second)).toBeLessThan(priceOf(first));

  // Drag the upper line down: the price follows, the chart does not pan
  const timeAxis = async () => {
    await page.mouse.move(box.x + 2, box.y - 5); // no crosshair label on it
    return (await page.screenshot({ clip: { x: box.x, y: box.y + box.height - 20, width: 500, height: 18 } })).toString("base64");
  };
  const axis = await timeAxis();
  await page.mouse.move(x, upper);
  await page.mouse.down();
  await page.mouse.move(x + 60, middle, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => server.patches.length).toBe(1);
  const moved = (await drawn(page))[0];
  expect(priceOf(moved)).toBeLessThan(priceOf(first));
  expect(priceOf(moved)).toBeGreaterThan(priceOf(second));
  expect(server.patches[0]).toEqual({ id: "a1", price: priceOf(moved) });
  expect(await timeAxis()).toBe(axis);

  // A click on the line opens its menu; every choice is saved at once
  await page.mouse.click(x, middle);
  const editor = page.getByTestId("alert-editor");
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "Вверх" }).click();
  await editor.getByRole("button", { name: "По закрытию свечи" }).click();
  await expect.poll(async () => (await drawn(page))[0]).toBe(`${priceOf(moved)}:crossUp:5m`);
  await editor.getByRole("button", { name: "15m" }).click();
  await editor.getByRole("checkbox").check();
  await expect.poll(async () => (await drawn(page))[0]).toBe(`${priceOf(moved)}:crossUp:15m:repeat`);
  await expect.poll(() => server.alerts[0]).toMatchObject({ kind: "crossUp", trigger: "close", tf: "15m", repeat: true });

  // Another symbol has its own alerts; back on BTC they are there, after a reload too
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await page.locator('[data-testid="asset-row"][data-symbol="ETHUSDT"]').click();
  await expect(chart(page)).toHaveAttribute("data-key", "ETHUSDT|5m");
  await expect.poll(() => drawn(page)).toEqual([]);
  await page.reload();
  await page.locator('[data-testid="asset-row"][data-symbol="BTCUSDT"]').click();
  await expect.poll(() => drawn(page)).toHaveLength(2);

  await expect(async () => {
    await page.mouse.click(x, lower, { button: "right" });
    await expect(editor).toBeVisible({ timeout: 500 });
  }).toPass();
  await editor.getByRole("button", { name: "Удалить" }).click();
  await expect.poll(() => drawn(page)).toHaveLength(1);
  await expect.poll(() => server.alerts.map((a) => a.id)).toEqual(["a1"]);
});

test("a trade crosses the level: Hint, sound, notification, the line is gone and the server is told", async ({ page }) => {
  await installNotifyRecorders(page, "granted");
  const alert = (over: Partial<PriceAlert>): PriceAlert =>
    ({ id: "x", symbol: "BTCUSDT", kind: "cross", trigger: "tick", repeat: false, price: 45_000, createdTs: 1, active: true, ...over });
  // what fired an hour ago, with the page closed, is told when it opens
  const missed = { ts: Date.now() - 3_600_000, id: "m:0", side: "short", price: 2999, alert: alert({ id: "m", symbol: "ETHUSDT", price: 3000, active: false, firedTs: Date.now() - 3_600_000 }) };
  const backend = await mockBackend(page, { settings: { notify: { browser: true, telegram: false, sound: true, volume: 0.5, minSr: 70, favoritesOnly: false } } });
  const server = await mockAlerts(page, [alert({ id: "once", kind: "crossUp" }), alert({ id: "again", price: 45_010, repeat: true })], [missed]);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect.poll(() => drawn(page)).toEqual(["45000:crossUp:tick", "45010:cross:tick:repeat"]);
  const cards = page.locator('[data-testid="hint-toast"][data-rule="H27"]');
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("ETHUSDT");
  await cards.click();
  await page.locator("body").click({ position: { x: 5, y: 5 } }); // the sound needs a first click
  const before = (await tonesPlayed(page)).length;

  let id = 100;
  const trade = (price: number) => backend.push({ e: "aggTrade", E: Date.now(), T: Date.now(), s: "BTCUSDT", a: ++id, p: String(price), q: "1", f: id, l: id, m: false });
  await expect(async () => {
    trade(44_990);
    await expect(page.getByTestId("last-price")).toHaveText(/44.?990/, { timeout: 500 });
  }).toPass();
  trade(45_001);
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("45000");
  await expect.poll(() => drawn(page)).toEqual(["45010:cross:tick:repeat"]);
  await expect.poll(() => server.patches).toEqual([{ id: "once", fired: { after: 0, side: "long", price: 45_001 } }]);
  expect((await tonesPlayed(page)).slice(before)).toEqual(ALERT_TONES);
  expect(await notificationTitles(page)).toContain("BTCUSDT ▲");

  // the repeating one fires and stays; crossed back right away, it is silent
  trade(45_011);
  await expect(cards).toHaveCount(2);
  trade(45_005);
  trade(45_012);
  await expect.poll(() => server.patches.map((p) => p.id)).toEqual(["once", "again"]);
  expect(await drawn(page)).toEqual(["45010:cross:tick:repeat"]);
  await expect(cards).toHaveCount(2);

  // told once: not after a reload
  await page.reload();
  await expect.poll(() => drawn(page)).toEqual(["45010:cross:tick:repeat"]);
  await expect(page.getByTestId("hint-toast")).toHaveCount(0);
});
