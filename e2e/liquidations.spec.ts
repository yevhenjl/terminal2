import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { makeCandles, mockBackend } from "./support/backend";
import { prepareDevServer, startDevServer, stopDevServer } from "./support/dev-server";
import { writeLiquidationsRecording } from "./support/liquidations-recording";
import { pickTf } from "./support/tf";

const chart = (page: Page) => page.getByTestId("candle-chart");
const MIN = 60_000;
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

test("liquidation markers: stored and live minutes summed on their candles, size by sum, regrouped on a timeframe switch", async ({ page }) => {
  await mockBackend(page);
  const last = makeCandles("5m", 1)[0].t;
  const older = last - 12 * 5 * MIN; // the same 5m slot an hour ago
  const quarter = (t: number) => Math.floor(t / (15 * MIN)) * 15 * MIN;
  await page.route("**/api/liquidations?*", (route) => route.fulfill({
    json: {
      minutes: new URL(route.request().url()).searchParams.get("symbol") !== "BTCUSDT" ? [] : [
        { t: older, side: "long", usdt: 300_000, count: 3 },
        { t: older + 4 * MIN, side: "long", usdt: 250_000, count: 1 },
        { t: older + MIN, side: "short", usdt: 60_000, count: 1 },
        { t: last, side: "short", usdt: 10_000, count: 1 },
      ],
    },
  }));
  await page.route("**/api/stream", (route) => route.fulfill({
    status: 200, contentType: "text/event-stream",
    body: `retry: 60000\n${sse("snapshot", { ts: Date.now(), tickers: [] })}${sse("liquidations", {
      ts: Date.now(),
      // the last minute grew since the stored answer; another symbol's row is not ours
      rows: [{ symbol: "BTCUSDT", t: last, side: "short", usdt: 40_000, count: 2 }, { symbol: "ETHUSDT", t: last, side: "long", usdt: 9e6, count: 1 }],
    })}`,
  }));
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute(
    "data-liquidations", `${older}:long:550000:large ${older}:short:60000:medium ${last}:short:40000:small`,
  );

  await pickTf(page, "15m");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|15m");
  await expect(chart(page)).toHaveAttribute(
    "data-liquidations", `${quarter(older)}:long:550000:large ${quarter(older)}:short:60000:medium ${quarter(last)}:short:40000:small`,
  );
});

test("the whole path on a recording: `!forceOrder@arr` → SQLite → the chart, kept across a server restart", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  const setup = await prepareDevServer();
  const recording = writeLiquidationsRecording(join(setup.dir, "recording.jsonl"), 20_000);
  // the recording's last history candle opened at 11:00 UTC; the replay adds the next ones
  const first = Date.UTC(2026, 11, 17, 11);
  const expected = [
    `${first}:long:31834:small`, `${first}:short:91040:medium`,
    `${first + 5 * MIN}:long:589700:large`, `${first + 5 * MIN}:short:4535:small`,
    `${first + 10 * MIN}:short:4535:small`,
  ].join(" ");
  let server = await startDevServer(setup, { FIXTURES_FILE: recording });
  try {
    await page.goto(setup.origin);
    await expect(chart(page)).toHaveAttribute("data-liquidations", expected, { timeout: 90_000 });

    // the second server replays the plain recording, so what it shows comes from the database
    await stopDevServer(server);
    server = await startDevServer(setup);
    await page.goto(setup.origin);
    // the 11:00 candle is in the history: no need to wait for the replay to reach the later ones again
    await expect(chart(page)).toHaveAttribute("data-liquidations", new RegExp(`^${first}:long:31834:small ${first}:short:91040:medium`), { timeout: 60_000 });
  } catch (error) {
    await testInfo.attach("server.log", { path: setup.logPath, contentType: "text/plain" }).catch(() => {});
    throw error;
  } finally {
    await stopDevServer(server);
    setup.cleanup();
  }
});
