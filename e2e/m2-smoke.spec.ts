import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, test, type Page } from "@playwright/test";
import { DEFAULTS } from "../config/defaults";
import { parseRecording } from "../lib/fixtures/recording";
import type { PriceAlert } from "../lib/types";
import { drawnAlerts } from "./support/alerts";
import { bins, bookMid, bringBookIntoView } from "./support/book";
import { prepareDevServer, startDevServer, stopDevServer } from "./support/dev-server";
import { writeM2Recording } from "./support/m2-recording";
import { installNotifyRecorders, notificationTitles, tonesPlayed } from "./support/notify-recorders";

// M2 acceptance smoke (ticket 36): everything M2 draws and raises, on the real stack over one recording (see
// m2-recording.ts) with a database of its own. The numbers on the chart are compared with ones computed here from the
// recording. The page's answer of the exchange clock is the only stand-in: the recorded candles are days old, and the
// session VWAP, the previous day's levels and the heatmap all ask which day it is.

const chart = (page: Page) => page.getByTestId("candle-chart");
const attr = async (page: Page, name: string) => (await chart(page).getAttribute(name)) ?? "";
const pairs = (text: string) => Object.fromEntries(text.split(" ").filter(Boolean).map((p) => p.split(":") as [string, string]));

const TICK = 0.1;
const DAY = 86_400_000;
const ALERT_TONES = [1175, 880, 1175, 880];

type Row = (string | number)[];
const recording = parseRecording(readFileSync("fixtures/recording.jsonl", "utf8"));
const recorded = (interval: string) =>
  recording.rest.find((r) => r.path === "/fapi/v1/klines" && r.params.interval === interval)!.body as Row[];
const lastCandleT = Number(recorded("5m").at(-1)![0]);

/** OHLC of a closed 5m candle: from the recorded history, or from the live event that closed it. */
function closedCandle(t: number): { o: number; h: number; l: number; c: number } {
  const row = recorded("5m").slice(0, -1).find((k) => Number(k[0]) === t);
  if (row) return { o: Number(row[1]), h: Number(row[2]), l: Number(row[3]), c: Number(row[4]) };
  for (const e of recording.ws) {
    const k = (e.data as { k?: { t: number; x: boolean; o: string; h: string; l: string; c: string } }).k;
    if (e.stream === "btcusdt@kline_5m" && k?.t === t && k.x) return { o: Number(k.o), h: Number(k.h), l: Number(k.l), c: Number(k.c) };
  }
  throw new Error(`no closed candle ${t} in the recording`);
}

/** PRD §5: the session VWAP and σ over the recorded 1m candles of the UTC day, up to the one opening at `lastT`. */
function sessionVwap(lastT: number): { vwap: number; sigma: number } {
  const day = Math.floor(lastT / DAY) * DAY;
  const ks = recorded("1m").filter((k) => Number(k[0]) >= day && Number(k[0]) <= lastT);
  const tp = ks.map((k) => (Number(k[2]) + Number(k[3]) + Number(k[4])) / 3);
  const v = ks.map((k) => Number(k[5]));
  const volume = v.reduce((a, b) => a + b, 0);
  const vwap = tp.reduce((s, p, i) => s + p * v[i], 0) / volume;
  return { vwap, sigma: Math.sqrt(tp.reduce((s, p, i) => s + v[i] * (p - vwap) ** 2, 0) / volume) };
}

test("M2 smoke on fixtures: Fib, VWAP, book, heatmap, HTF levels, Scalp Rating, Hints and Price Alerts on the real stack", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  const setup = await prepareDevServer();
  // SOLUSDT climbs 3% every 4 s of real time, as in the M1 smoke; the liquidations come 12 s after the start
  const recordingFile = writeM2Recording(
    join(setup.dir, "recording.jsonl"), { symbol: "SOLUSDT", startMs: 20_000, stepMs: 20_000, stepPct: 3 }, 60_000,
  );
  const server = await startDevServer(setup, { FIXTURES_FILE: recordingFile, FIXTURES_SPEED: "5" });
  try {
    await installNotifyRecorders(page, "granted");
    await page.route("**/api/time", (route) => route.fulfill({ json: { exchangeTime: lastCandleT + 60_000 } }));
    await page.setViewportSize({ width: 1440, height: 900 }); // the smallest screen of PRD §4
    await page.goto(setup.origin);
    await expect(chart(page)).toHaveAttribute("data-source", "network");
    await expect(page.getByTestId("connection")).toHaveText(/Связь есть/);

    // Fib (§7): the grid of a closed candle, «Продолжение», each level by the formula to a tick
    await expect(chart(page)).toHaveAttribute("data-fib", "on");
    await expect(chart(page)).toHaveAttribute("data-fib-anchor-t", /\d/);
    const [anchorT, fib] = [Number(await attr(page, "data-fib-anchor-t")), pairs(await attr(page, "data-fib-levels"))];
    const k = closedCandle(anchorT);
    expect(Object.keys(fib)).toEqual(expect.arrayContaining(["1.414", "1.618"]));
    for (const [level, price] of Object.entries(fib)) {
      const r = (k.h - k.l) * Number(level);
      expect(Math.abs(Number(price) - (k.c >= k.o ? k.l + r : k.h - r))).toBeLessThanOrEqual(TICK);
    }

    // HTF levels (§5): on for 1d by default, equal to the High / Low of the previous recorded day and today's Open
    await expect(chart(page)).toHaveAttribute("data-htf", "1d");
    await expect(chart(page)).toHaveAttribute("data-htf-levels", /PH:/);
    const today = Math.floor(lastCandleT / DAY) * DAY;
    const hours = (from: number) => recorded("1h").filter((h) => Number(h[0]) >= from && Number(h[0]) < from + DAY);
    const levels = pairs(await attr(page, "data-htf-levels"));
    expect(Number(levels.PH)).toBeCloseTo(Math.max(...hours(today - DAY).map((h) => Number(h[2]))), 1);
    expect(Number(levels.PL)).toBeCloseTo(Math.min(...hours(today - DAY).map((h) => Number(h[3]))), 1);
    expect(Number(levels.O)).toBeCloseTo(Number(hours(today)[0][1]), 1);

    // VWAP (§5): `V`, the session line and its ±2.5σ bands equal to the hand calculation to a tick
    await page.keyboard.press("v");
    await expect(chart(page)).toHaveAttribute("data-vwap-session", /\d/);
    const { vwap, sigma } = sessionVwap(Number(await attr(page, "data-vwap-session-t")));
    expect(Math.abs(Number(await attr(page, "data-vwap-session")) - vwap)).toBeLessThan(TICK);
    const bands = (await attr(page, "data-vwap-bands")).split(" ").map(Number);
    for (const [band, n] of [[bands[0], -2.5], [bands.at(-1)!, 2.5]]) expect(Math.abs(band - (vwap + n * sigma))).toBeLessThan(TICK);
    await expect(page.getByTestId("vwap-legend")).toContainText("VWAP сессии");

    // Order book (§6): the sum of both exchanges in the strip, bids below asks, the imbalance in the top bar
    await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:live binance:live", { timeout: 30_000 });
    await expect(chart(page)).toHaveAttribute("data-book-source", "sum");
    await bringBookIntoView(page);
    await expect.poll(async () => (await bins(page)).some(([from]) => Math.abs(from / bookMid - 1) < 0.002)).toBe(true);
    const strip = await bins(page);
    const far = strip.filter(([from]) => Math.abs(from / bookMid - 1) > 0.002);
    expect(far.every(([from, bid, ask]) => (from < bookMid ? ask === 0 : bid === 0))).toBe(true);
    for (const pct of ["0.5", "1"]) {
      await expect(page.getByTestId(`book-imbalance-${pct}`)).toHaveAttribute("data-value", /\d/);
      expect(Math.abs(Number(await page.getByTestId(`book-imbalance-${pct}`).getAttribute("data-value")))).toBeLessThanOrEqual(1);
    }

    // Walls (§6): within ±3% of the price, never less than 25 000 USDT, and one that held 30 s is confirmed
    await expect(chart(page)).toHaveAttribute("data-book-walls", /:on:/, { timeout: 45_000 });
    for (const wall of (await attr(page, "data-book-walls")).split(" ")) {
      const [side, from, usdt] = wall.split(":");
      expect(["bid", "ask"]).toContain(side);
      expect(Math.abs(Number(from) / bookMid - 1)).toBeLessThanOrEqual(0.031);
      expect(Number(usdt)).toBeGreaterThanOrEqual(DEFAULTS.book.wall.minUsdt);
    }

    // Heatmap (§6): on for 5m, a column a second, drawn under the candles
    await expect(chart(page)).toHaveAttribute("data-heatmap", "on");
    await expect.poll(async () => Number(await attr(page, "data-heatmap-columns"))).toBeGreaterThanOrEqual(10);
    await expect(chart(page)).toHaveAttribute("data-heatmap-drawn", /^[1-9]\d*:label$/);

    // Liquidations (§8): `!forceOrder@arr` through the server to the candle
    await expect(chart(page)).toHaveAttribute("data-liquidations", new RegExp(`${lastCandleT}:long:31834:small ${lastCandleT}:short:91040:medium`));

    // Scalp Rating (§10.6): «Топ для скальпа» opens first, with SR, its reasons and the breakdown
    await page.locator("body").press("r");
    const panel = page.getByTestId("recommended-panel");
    await expect(panel.getByTestId("recommended-tab-top")).toHaveAttribute("aria-selected", "true");
    await expect(panel.getByTestId("sr-uncalibrated")).toBeVisible();
    const btc = panel.locator('[data-testid="top-row"][data-symbol="BTCUSDT"]');
    await expect(btc).toBeVisible();
    await expect(btc.getByTestId("top-reasons")).toContainText("ER");
    await btc.getByTestId("top-sr").hover();
    await expect(panel.getByTestId("sr-breakdown").getByTestId("sr-component-eff")).toContainText(/\d/);
    // the other tabs: the Impulse of the climbing SOLUSDT, and both Breakout lists
    for (const tab of ["breakoutLong", "breakoutShort"]) {
      await panel.getByTestId(`recommended-tab-${tab}`).click();
      await expect(panel.getByTestId(`recommended-tab-${tab}`)).toHaveAttribute("aria-selected", "true");
    }
    await panel.getByTestId("recommended-tab-impulse").click();
    await expect(panel.getByTestId("impulse-row").filter({ hasText: "SOL" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    // Price Alerts (§13.4): «Алерт здесь» puts a line on the chart and a row in the server's table
    const box = (await chart(page).boundingBox())!;
    // low on the candles: the Hint cards stand in the top left corner
    await page.mouse.click(box.x + 300, box.y + 330, { button: "right" });
    await page.getByTestId("alert-here").click();
    await expect.poll(() => drawnAlerts(page)).toHaveLength(1);
    const [line] = await drawnAlerts(page);
    const alertsOnServer = async () => ((await (await fetch(`${setup.origin}/api/alerts`)).json()) as { alerts: PriceAlert[] }).alerts;
    await expect.poll(async () => (await alertsOnServer()).map((a) => `${a.symbol}:${a.price}:${a.active}`)).toEqual([`BTCUSDT:${line.split(":")[0]}:true`]);

    // …and the server alone watches a symbol no chart shows: SOLUSDT climbs over a level 4% up within a few steps
    const sol = Number((await (await fetch(`${setup.origin}/api/stream`).then(async (res) => {
      const reader = res.body!.getReader();
      let text = "";
      while (!text.includes("\n\n")) text += new TextDecoder().decode((await reader.read()).value);
      await reader.cancel();
      return new Response(text.match(/^data: (.*)$/m)![1]);
    })).json() as { tickers: { symbol: string; last: number }[] }).tickers.find((t) => t.symbol === "SOLUSDT")!.last);
    const level = Number((sol * 1.04).toFixed(2));
    const made = await fetch(`${setup.origin}/api/alerts`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: "SOLUSDT", kind: "crossUp", trigger: "tick", repeat: false, price: level }),
    });
    expect(made.status).toBe(201);
    // H27 on the chart of BTCUSDT, with its sound and notification
    const fired = page.locator('[data-testid="hint-toast"][data-rule="H27"]');
    await expect(fired).toContainText(/Алерт SOLUSDT: цена [\d.]+ ▲/, { timeout: 30_000 });
    await expect.poll(async () => (await tonesPlayed(page)).join()).toContain(ALERT_TONES.join());
    expect((await notificationTitles(page)).some((t) => t.includes("SOLUSDT"))).toBe(true);
    await fired.click();
    await expect(fired).toHaveCount(0);

    // Hints (§11): what came is in the bell's history, `H` hides the cards
    await page.keyboard.press("Shift+H");
    await expect(page.getByTestId("hint-history").locator('[data-testid="hint-row"][data-rule="H27"]')).toHaveCount(1);
    await page.keyboard.press("Escape");
    await page.keyboard.press("h");
    await expect(page.getByTestId("hints-button")).toHaveAttribute("data-hints", "hidden");
    await page.keyboard.press("h");

    // A reload keeps the VWAP, the levels' timeframe and the alert that has not fired
    await page.reload();
    await expect(chart(page)).toHaveAttribute("data-vwap", "on");
    await expect(chart(page)).toHaveAttribute("data-htf", "1d");
    await expect.poll(() => drawnAlerts(page)).toEqual([line]);

    // What is kept for later checks is in the database: Hints, Scalp Rating snapshots, liquidations, the fired alert
    const db = new Database(setup.dbPath, { readonly: true });
    try {
      const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      expect(count("SELECT COUNT(*) AS n FROM hints WHERE rule_id = 'H05' AND symbol = 'SOLUSDT'")).toBeGreaterThan(0);
      expect(count("SELECT COUNT(*) AS n FROM hints WHERE rule_id = 'H27' AND symbol = 'SOLUSDT'")).toBe(1);
      expect(count("SELECT COUNT(*) AS n FROM rating_snapshots WHERE symbol = 'BTCUSDT'")).toBeGreaterThan(0);
      expect(count("SELECT COUNT(*) AS n FROM liquidations WHERE symbol = 'BTCUSDT'")).toBeGreaterThan(0);
    } finally {
      db.close();
    }
    expect((await alertsOnServer()).find((a) => a.symbol === "SOLUSDT")).toMatchObject({ active: false, price: level });
  } catch (error) {
    await testInfo.attach("server.log", { path: setup.logPath, contentType: "text/plain" }).catch(() => {});
    throw error;
  } finally {
    await stopDevServer(server);
    setup.cleanup();
  }
});
