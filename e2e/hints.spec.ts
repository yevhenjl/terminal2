import { expect, test, type Page } from "@playwright/test";
import { makeHint, type HintInput } from "../lib/hints/rules";
import { makeCandles, mockBackend } from "./support/backend";
import { serveMarketSocket } from "./support/market-socket-server";
import { CHART_HINTS_OFF } from "./support/settings";

// Tickets 30 and 33: the Hints on the chart. The first test scripts `/api/stream`; the second gives the page a real
// market socket, because H16 speaks about live data that `context.setOffline` must really cut.

const MIN = 60_000;
const chart = (page: Page) => page.getByTestId("candle-chart");
const toasts = (page: Page) => page.getByTestId("hint-toast").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rule));
const rows = (page: Page) => page.getByTestId("hint-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rule));
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

test("Hints from the stream: cards, markers, the bell's history, `H`, per-rule settings", async ({ page }) => {
  // the scripted market socket stays silent, so H16 would join in; so would the Walls of the replayed book, once the test
  // takes long enough for one to hold its 30 s
  const off = { enabled: false, sound: false, minSeverity: "info" as const };
  const othersOff = { H06: off, H07: off, H13: off, H16: off, H29: off };
  const backend = await mockBackend(page, { settings: { hints: othersOff } });
  const last = makeCandles("5m", 1)[0].t;
  const quarter = (t: number) => Math.floor(t / (15 * MIN)) * 15 * MIN;
  const hint = (over: Partial<HintInput>) =>
    makeHint({ ruleId: "H01", ts: last, symbol: "BTCUSDT", tf: "15m", eventId: `${over.ruleId}${over.ts}`, payload: { side: "long", level: 100.5, dist: 0.12 }, ...over });
  const old = last - 400 * 5 * MIN; // older than the 300 candles loaded first: the chart pages back to it
  const hints = [
    hint({ ts: old, candleTime: quarter(old) }),
    hint({ ruleId: "H04", ts: last - 5 * MIN, candleTime: quarter(last - 5 * MIN), payload: { side: "long", level: 100.5 } }),
    hint({ ts: last - 60_000, eventId: "eth", symbol: "ETHUSDT" }),
    hint({ ruleId: "H27", tf: undefined, payload: { symbol: "BTCUSDT", side: "long", price: 100.5, last: 100.6 } }),
  ];
  const tickers = ["BTCUSDT", "ETHUSDT"].map((symbol) => ({ symbol, last: 100, change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 }));
  await page.route("**/api/stream", (route) => route.fulfill({
    status: 200, contentType: "text/event-stream",
    body: `retry: 600000\n${sse("snapshot", { ts: Date.now(), tickers })}${sse("hint", { ts: Date.now(), hints })}`,
  }));
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");

  // Cards, newest first; ETH's waits for its own chart. Markers on the candles the Hints are about
  await expect.poll(() => toasts(page)).toEqual(["H27", "H04", "H01"]);
  await expect(page.getByTestId("hint-toast").first()).toHaveText(/Алерт BTCUSDT: цена 100\.5/);
  await expect(chart(page)).toHaveAttribute("data-hints", `${last - 5 * MIN}:H04 ${last}:H27`);

  // The cards do not stop the chart: the critical one hands the wheel on, the others let the pointer through
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="candle-chart"]')!;
    el.addEventListener("wheel", () => { el.dataset.wheels = String(Number(el.dataset.wheels ?? 0) + 1); }, { capture: true });
  });
  await page.locator('[data-testid="hint-toast"][data-rule="H27"]').hover();
  await page.mouse.wheel(0, -120);
  await expect(chart(page)).toHaveAttribute("data-wheels", "1");
  const under = await page.locator('[data-testid="hint-toast"][data-rule="H04"]').evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top + height / 2)?.tagName;
  });
  expect(under).toBe("CANVAS");

  // A click takes the critical card away; it stays in the history
  await page.locator('[data-testid="hint-toast"][data-severity="critical"]').click();
  await expect.poll(() => toasts(page)).toEqual(["H04", "H01"]);
  await page.locator("body").press("Shift+H");
  const history = page.getByTestId("hint-history");
  await expect(history).toBeVisible();
  await expect.poll(() => rows(page)).toEqual(["H27", "H04", "H01"]);
  await page.getByTestId("hint-filter-critical").click();
  await expect.poll(() => rows(page)).toEqual(["H27"]);
  await page.getByTestId("hint-filter-all").click();

  // A click in the history scrolls the chart to the Hint's candle
  await page.locator('[data-testid="hint-row"][data-rule="H01"]').click();
  await expect(chart(page)).toHaveAttribute("data-scrolled-to", String(old));

  // Its marker, now in the middle of the chart, shows the text under the pointer
  const pane = (await chart(page).locator("canvas").first().boundingBox())!;
  const tooltip = page.getByTestId("hint-marker-tooltip");
  await expect(async () => {
    for (let y = pane.y + 60; y < pane.y + pane.height && !(await tooltip.isVisible()); y += 6) await page.mouse.move(pane.x + pane.width / 2, y);
    await expect(tooltip).toHaveText(/H01 · Внимание! Возможен пробой вверх \(100\.5, 0\.12%\)/, { timeout: 500 });
  }).toPass();

  // The Hint of the other symbol joins when its chart is opened; a click on one of BTC's opens BTC at its candle
  await page.locator('[data-testid="asset-row"][data-symbol="ETHUSDT"]').click();
  await expect(chart(page)).toHaveAttribute("data-key", "ETHUSDT|5m");
  await expect.poll(() => rows(page)).toEqual(["H27", "H01", "H04", "H01"]);
  await expect.poll(() => toasts(page)).toEqual(["H01"]);
  await page.locator('[data-testid="hint-row"][data-rule="H04"]').click();
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-scrolled-to", String(last - 5 * MIN));

  // `H` hides the cards and crosses the bell out; saved over a reload
  await page.locator("body").press("h");
  await expect.poll(() => toasts(page)).toEqual([]);
  await expect(page.getByTestId("hints-button")).toHaveAttribute("data-hints", "hidden");
  await expect.poll(() => rows(page)).toHaveLength(4);
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(0);

  // Settings: switching a rule off takes its card and marker away
  await page.getByTestId("settings-button").click();
  await page.getByLabel("H04: включена").uncheck();
  await expect(chart(page)).toHaveAttribute("data-hints", `${last}:H27`);
  expect(backend.settingsPuts.at(-1)?.hints).toEqual({ ...CHART_HINTS_OFF, ...othersOff, H04: { enabled: false, sound: true, minSeverity: "info" } });
});

test("an Impulse and a confirmed Breakout say what such Signals gave on history, on the card and over the table", async ({ page }) => {
  const last = makeCandles("5m", 1)[0].t;
  const history = (n: number, avgR: number) => ({ n, avgR, seR: 0.03, coins: 30, from: Date.UTC(2026, 7, 23), to: Date.UTC(2026, 11, 21) });
  await mockBackend(page, {
    settings: { hints: { H16: { enabled: false, sound: false, minSeverity: "info" } } },
    signalHistory: { impulse5m: history(1200, -0.15), breakout15m: history(150, 0.4) },
  });
  const hints = [
    makeHint({ ruleId: "H03", ts: last, symbol: "BTCUSDT", tf: "15m", eventId: "b1:confirmed", payload: { side: "long", level: 100.5, rvol: 2.1, strength: 77 } }),
    makeHint({ ruleId: "H05", ts: last, symbol: "BTCUSDT", tf: "5m", eventId: "i1", payload: { side: "long", pct: 6.2 } }),
  ];
  const tickers = [{ symbol: "BTCUSDT", last: 100, change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 }];
  await page.route("**/api/stream", (route) => route.fulfill({
    status: 200, contentType: "text/event-stream",
    body: `retry: 600000\n${sse("snapshot", { ts: Date.now(), tickers })}${sse("hint", { ts: Date.now(), hints })}`,
  }));
  await page.goto("/");
  const card = (rule: string) => page.locator(`[data-testid="hint-toast"][data-rule="${rule}"]`);
  await expect(card("H05")).toContainText(/На истории: −0,15 ± 0,06 R после издержек \(n = 1\s200\), сигнал убыточен/);
  await expect(card("H03")).toContainText(/На истории: \+0,40 ± 0,06 R после издержек \(n = 150\), сделок мало/);
  await expect(card("H05")).toHaveAttribute("data-severity", "warning");

  await page.locator("body").press("r");
  const panel = page.getByTestId("recommended-panel");
  await panel.getByTestId("recommended-tab-impulse").click();
  await expect(panel.getByTestId("signal-history")).toContainText("На истории: −0,15");
  await panel.getByTestId("recommended-tab-breakoutLong").click();
  await expect(panel.getByTestId("signal-history")).toContainText("Подтверждённый Пробой на истории: +0,40");
});

test("H16 within 6 s after the network is gone, away when the data is back, and stored on the server", async ({ page, context }) => {
  await mockBackend(page);
  const market = await serveMarketSocket(page);
  const saved: { hints: { ruleId: string; symbol: string; tf: string; severity: string; payload: unknown }[] }[] = [];
  await page.route("**/api/hints", async (route) => {
    saved.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto("/");
  await expect(page.getByTestId("connection")).toHaveText(/Связь есть/);
  await expect(page.getByTestId("last-price")).toHaveText(/\d/);
  await page.waitForTimeout(7000); // live data alone never raises it
  const h16 = page.locator('[data-testid="hint-toast"][data-rule="H16"]');
  await expect(h16).toHaveCount(0);

  await context.setOffline(true);
  await expect(h16).toHaveText(/Данные устарели, не принимайте решений/, { timeout: 6000 });
  await context.setOffline(false);
  await expect(h16).toHaveCount(0, { timeout: 30_000 });
  // the recorded book is played by the clock: at some hours a Wall of it raises H06 first
  await expect.poll(() => saved.flatMap((b) => b.hints).find((h) => h.ruleId === "H16"), { timeout: 15_000 }).toMatchObject({
    ruleId: "H16", symbol: "BTCUSDT", tf: "5m", severity: "critical", payload: { reason: "ws" },
  });
  market.close();
});

test("a quiet symbol is not stale data: no trades for 7 s while its mark price keeps coming raises no H16", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  for (let i = 0; i < 14; i++) {
    backend.push({ e: "markPriceUpdate", E: Date.now(), s: "BTCUSDT", p: "45008.0", i: "45019.1", P: "45232.4", r: "0.0001", T: Date.now() + 3_600_000 });
    await page.waitForTimeout(500);
  }
  await expect(page.getByTestId("stale-frame")).toBeVisible(); // the frame is about the candles alone
  await expect(page.getByTestId("hint-toast")).toHaveCount(0);
});

test("the chart's own rules: funding is near, the price comes into the Fib zone, a wick over the previous day's High closes back", async ({ page }) => {
  const on = { enabled: true, sound: true, minSeverity: "info" as const };
  const backend = await mockBackend(page, {
    settings: { htfLevels: "1d", hints: { H08: on, H18: on, H22: on } },
    // the synthetic candles are waves of the clock: a High above every 5m close, or at some hours nothing could sweep it
    htfCandles: { "1d": (limit) => makeCandles("1d", limit).map((c) => ({ ...c, h: 45_300 })) },
  });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await expect(chart(page)).toHaveAttribute("data-htf-levels", /PH:/);
  await expect(chart(page)).toHaveAttribute("data-fib-levels", /1\.618:/);
  expect(await toasts(page)).toEqual([]);

  backend.push({ e: "markPriceUpdate", E: Date.now(), s: "BTCUSDT", p: "45008.0", i: "45019.1", P: "45232.4", r: "0.0001", T: Date.now() + 100_000 });
  await expect(page.locator('[data-testid="hint-toast"][data-rule="H18"]')).toHaveText(/Расчёт funding через 2 мин/);

  const last = Number(await chart(page).getAttribute("data-last-t"));
  const levels = Object.fromEntries((await chart(page).getAttribute("data-fib-levels"))!.split(" ").map((l) => l.split(":").map(Number)));
  const kline = (c: number, h: number, closed: boolean) => backend.push({
    e: "kline", E: Date.now(), s: "BTCUSDT",
    k: { t: last, i: "5m", x: closed, n: 100, o: "45000", h: String(h), l: "44900", c: String(c), v: "10", q: "450000", Q: "200000" },
  });
  const inZone = (levels["1.414"] + levels["1.618"]) / 2;
  kline(inZone, inZone, false);
  await expect(page.locator('[data-testid="hint-toast"][data-rule="H08"]')).toHaveText(/Цена в зоне Fib 1\.414–1\.618/);

  const ph = Number(/PH:([\d.]+)/.exec((await chart(page).getAttribute("data-htf-levels"))!)![1]);
  kline(44_950, ph + 20, true);
  await expect(page.locator('[data-testid="hint-toast"][data-rule="H22"]')).toHaveText(/Снятие ликвидности над 1д PH, возврат под уровень/);
  // on the candle that swept the level, also when the next one has begun
  await expect(chart(page)).toHaveAttribute("data-hints", new RegExp(`${last}:H22`));
});
