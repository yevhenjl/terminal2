import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { DEFAULTS } from "../config/defaults";
import { cachePath, DAY_MS, dayName } from "../lib/backtest/archive/files";
import { klineFormat } from "../lib/backtest/archive/parse";
import { madeUpMinutes } from "../lib/backtest/testing/market";
import type { BacktestReport, BacktestTrade, Settings } from "../lib/types";
import { mockBackend } from "./support/backend";
import { prepareDevServer, startDevServer, stopDevServer } from "./support/dev-server";

// The whole way of a backtest in a real Next.js server: the API, the worker thread as Turbopack bundles it, SSE, SQLite.
// The history is made up and lies in the archive's cache; for every other file the «archive» has a 404.
const FROM = Date.parse("2026-10-10T00:00:00Z");
const SYMBOL = "MADEUSDT";

function writeHistory(root: string) {
  const first = FROM - 3 * DAY_MS;
  const days = 7;
  const minutes = madeUpMinutes(first, days * 1440, 9);
  for (let d = 0; d < days; d++) {
    const path = cachePath(root, SYMBOL, "1m", dayName(first + d * DAY_MS));
    mkdirSync(dirname(path), { recursive: true });
    const rows = minutes.slice(d * 1440, (d + 1) * 1440)
      .map((c) => [c.t, c.o, c.h, c.l, c.c, c.v, c.t + 59_999, c.qv, c.trades, 0, c.takerBuyQv, 0].join(","));
    writeFileSync(path, `${[klineFormat("1m").header, ...rows].join("\n")}\n`);
  }
}

/** Events of an SSE response until the server ends it. */
async function readStream(response: Response): Promise<{ name: string; data: { status: string; progress: number } }[]> {
  const text = await response.text();
  return text.split("\n\n").filter((frame) => frame.startsWith("event:")).map((frame) => {
    const [name, data] = frame.split("\n");
    return { name: name.slice("event: ".length), data: JSON.parse(data.slice("data: ".length)) };
  });
}

// The books' sockets live in a worker, out of the mock's reach
const BOOK_OFF: Partial<Settings> = { bookShow: false, heatmap: { "1m": false, "5m": false, "15m": false, "1h": false, "4h": false } };

/** A server with the made-up history. While the gate is shut its archive does not answer: a run stays where it is. */
async function startServer() {
  const setup = await prepareDevServer();
  let gate = Promise.withResolvers<void>();
  const archive = createServer((_, response) => void gate.promise.then(() => response.writeHead(404).end()));
  await new Promise<void>((done) => archive.listen(0, "127.0.0.1", done));
  const cache = join(setup.dir, "archive");
  writeHistory(cache);
  const server = await startDevServer(setup, {
    FIXTURES: "", // the loader stays off with it; every other address is a dead port all the same
    ARCHIVE_DIR: cache, BINANCE_ARCHIVE: `http://127.0.0.1:${(archive.address() as AddressInfo).port}`,
  });
  return {
    origin: setup.origin,
    shut: () => { gate = Promise.withResolvers(); },
    open: () => gate.resolve(),
    stop: async () => {
      await stopDevServer(server);
      gate.resolve();
      archive.close();
      setup.cleanup();
    },
  };
}

test("a backtest over the API: progress on the stream, a report with trades, the same again on a repeat", async () => {
  test.setTimeout(180_000);
  const server = await startServer();
  try {
    const api = `${server.origin}/api/backtest`;
    const post = (body: unknown) => fetch(api, { method: "POST", body: JSON.stringify(body) });
    const body = { symbols: [SYMBOL], from: FROM, to: FROM + 3 * DAY_MS, events: ["breakout15m", "impulse5m", "hint", "ratingTop", "reversal"] };
    // the trader's own weights are what SR is made of
    const srWeights = { ...DEFAULTS.rating.weights, eff: DEFAULTS.rating.weights.eff - 5, act: DEFAULTS.rating.weights.act + 5 };
    expect((await fetch(`${server.origin}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ srWeights }) })).status).toBe(200);

    expect((await post({ ...body, kTp: -1 })).status).toBe(400);
    expect((await fetch(`${api}/nothing`)).status).toBe(404);
    expect((await fetch(`${api}/nothing/stream`)).status).toBe(404);
    expect((await post({ ...body, calibrate: true })).status).toBe(400); // three days are no training
    expect((await fetch(`${api}/nothing/calibration`, { method: "POST", body: JSON.stringify({ of: "rating" }) })).status).toBe(404);

    const run = async () => {
      server.shut();
      const started = await post(body);
      expect(started.status).toBe(202);
      const { runId } = await started.json() as { runId: string };
      const busy = await post(body);
      expect(busy.status).toBe(409);
      expect(await busy.json()).toMatchObject({ runId });

      const stream = await fetch(`${api}/${runId}/stream`);
      server.open();
      const events = await readStream(stream);
      expect(new Set(events.map((e) => e.name))).toEqual(new Set(["progress"]));
      expect(events.at(-1)!.data).toMatchObject({ runId, status: "done", progress: 1 });
      const report = await (await fetch(`${api}/${runId}?trades=1`)).json() as BacktestReport & { trades: BacktestTrade[] };
      return { events, report };
    };
    const { events, report } = await run();
    expect(events.length).toBeGreaterThan(1);
    expect(report).toMatchObject({ status: "done", symbols: [SYMBOL], params: { feeBps: 5, impulseMode: "move", rating: { weights: srWeights } } });
    expect(report.trades.length).toBeGreaterThan(10);
    expect(new Set(Object.keys(report.metrics).map((event) => event.split(":")[0]))).toEqual(new Set(body.events));
    // a Reversal Setup has the stop and the takes of its own plan
    const barriers = Object.keys(report.metrics).filter((event) => !event.startsWith("reversal"));
    expect(report.grid).toHaveLength(36 * barriers.length);
    expect(report.reversal!.variants).toHaveLength(16);
    expect(report.disabled.map((d) => d.effect).join()).toContain("H06, H07, H13 и H29 отключены");

    // what the terminal shows beside its Signals comes from this run, but not for another fee
    const confirmed = report.metrics["breakout15m:confirmed"];
    expect(confirmed.n).toBeGreaterThan(0);
    const beside = async (feeBps: number) => (await fetch(`${api}/signals?feeBps=${feeBps}&impulseMode=move`)).json();
    expect(await beside(5)).toMatchObject({ breakout15m: { n: confirmed.n, avgR: confirmed.avgR, coins: 1, from: report.params.from, to: report.params.to } });
    expect(await beside(4)).toEqual({ impulse5m: null, breakout15m: null });

    const some = await (await fetch(`${api}/${report.runId}?trades=1&event=ratingTop&limit=7`)).json() as { trades: BacktestTrade[] };
    expect(some.trades).toEqual(report.trades.filter((t) => t.event === "ratingTop").slice(0, 7));

    // a run without a calibration has nothing to apply, and the settings stay
    const settings = async () => (await fetch(`${server.origin}/api/settings`)).json() as Promise<Settings>;
    expect((await fetch(`${api}/${report.runId}/calibration`, { method: "POST", body: JSON.stringify({ of: "rating" }) })).status).toBe(409);
    expect(await settings()).toMatchObject({ srWeights, srCalibration: null });

    const again = (await run()).report;
    const bare = (r: typeof report) => ({ ...r, runId: "", trades: r.trades.map((t) => ({ ...t, runId: "" })) });
    expect(bare(again)).toEqual(bare(report));
  } finally {
    await server.stop();
  }
});

test("the page: a run shows its progress, then its results; a click on a trade opens the chart at its Signal", async ({ page }) => {
  test.setTimeout(180_000);
  const server = await startServer();
  try {
    await mockBackend(page, { settings: { lastSymbol: "BTCUSDT", defaultTf: "1h", ...BOOK_OFF } }); // the chart's side; `/api/backtest` is real
    await page.setViewportSize({ width: 1280, height: 900 }); // at 720 the badge of the dev server lies on «Запустить»
    await page.goto(`${server.origin}/backtest`);
    await expect(page.getByTestId("backtest-empty")).toBeVisible({ timeout: 60_000 });
    await page.getByLabel("Монеты через запятую").fill("made");
    await page.getByLabel("Первый день").fill("2026-10-10");
    await page.getByLabel("Последний день").fill("2026-10-12");

    // cancelled first: the archive does not answer
    server.shut();
    await page.getByRole("button", { name: "Запустить" }).click();
    await expect(page.getByRole("progressbar")).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "Отменить" }).click();
    await expect(page.getByTestId("backtest-failed")).toContainText("Прогон отменён");

    await page.getByRole("button", { name: "Запустить" }).click();
    const bar = page.getByRole("progressbar");
    await expect(bar).toBeVisible();
    expect(Number(await bar.getAttribute("aria-valuenow"))).toBeLessThan(100);
    // a reload finds the run again
    await page.reload();
    await expect(bar).toBeVisible();
    server.open();
    await expect(page.getByTestId("backtest-report")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('[data-testid="metrics-row"][data-event="breakout15m:breaking"]')).toBeVisible();
    await expect(page.getByTestId("r-curve").locator("canvas").first()).toBeVisible();
    await expect(page.getByTestId("decile-row").first()).toBeVisible();
    await expect(page.getByTestId("reversal-variants").locator("tbody tr")).toHaveCount(8);
    await expect(page.getByTestId("run-row")).toHaveCount(2);

    // the form came back with the run's own parameters
    await expect(page.getByLabel("Монеты через запятую")).toHaveValue("MADE");

    // a trade from the middle of the list: weeks before the candles the chart loads at first
    await expect(page.getByTestId("best-row").first()).toBeVisible();
    await page.getByRole("button", { name: "Пробой", exact: true }).click();
    await expect(page.getByTestId("grid-row")).toHaveCount(6);
    const list = page.getByTestId("backtest-trades");
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
    const row = list.getByTestId("trade-row").nth(12);
    const trade = await row.getAttribute("data-trade");
    const signalTs = Number(await row.getAttribute("data-signal-ts"));
    // the first request for the older candles fails: the chart tells that it is on its way, and gets there
    let failed = false;
    await page.route((url) => url.pathname === "/api/klines" && url.searchParams.get("tf") === "5m" && url.searchParams.has("endTime"), (route) => {
      if (failed) return route.fallback();
      failed = true;
      return route.fulfill({ status: 503, json: { error: "down" } });
    });
    await row.click();
    const chart = page.getByTestId("candle-chart");
    await expect(page.getByTestId("chart-jump")).toContainText("Загружаю историю до", { timeout: 60_000 });
    const candle = String(Math.floor(signalTs / 300_000) * 300_000);
    await expect(chart).toHaveAttribute("data-key", `${SYMBOL}|5m`, { timeout: 60_000 });
    await expect(chart).toHaveAttribute("data-scrolled-to", candle);
    await expect(chart).toHaveAttribute("data-moment", candle);
    await expect(page.getByTestId("chart-jump")).toHaveCount(0);
    expect(failed).toBe(true);
    expect(new URL(page.url()).search).toBe("");

    // back: the same run, the same event, the same trade in sight
    await page.goBack();
    const opened = page.locator(`[data-testid="trade-row"][data-trade="${trade}"]`);
    await expect(opened).toBeInViewport({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Пробой", exact: true })).toHaveAttribute("aria-pressed", "true");
  } finally {
    await server.stop();
  }
});
