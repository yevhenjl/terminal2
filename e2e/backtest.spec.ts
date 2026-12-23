import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { cachePath, DAY_MS, dayName } from "../lib/backtest/archive/files";
import { klineFormat } from "../lib/backtest/archive/parse";
import { madeUpMinutes } from "../lib/backtest/testing/market";
import type { BacktestReport, BacktestTrade } from "../lib/types";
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

test("a backtest over the API: progress on the stream, a report with trades, the same again on a repeat", async () => {
  test.setTimeout(180_000);
  const setup = await prepareDevServer();
  // no answer from the archive while the gate is shut: the run stays where it is
  let gate = Promise.withResolvers<void>();
  const archive = createServer((_, response) => void gate.promise.then(() => response.writeHead(404).end()));
  await new Promise<void>((done) => archive.listen(0, "127.0.0.1", done));
  const cache = join(setup.dir, "archive");
  writeHistory(cache);
  const server = await startDevServer(setup, {
    FIXTURES: "", // the loader stays off with it; every other address is a dead port all the same
    ARCHIVE_DIR: cache, BINANCE_ARCHIVE: `http://127.0.0.1:${(archive.address() as AddressInfo).port}`,
  });
  try {
    const api = `${setup.origin}/api/backtest`;
    const post = (body: unknown) => fetch(api, { method: "POST", body: JSON.stringify(body) });
    const body = { symbols: [SYMBOL], from: FROM, to: FROM + 3 * DAY_MS };

    expect((await post({ ...body, kTp: -1 })).status).toBe(400);
    expect((await fetch(`${api}/nothing`)).status).toBe(404);
    expect((await fetch(`${api}/nothing/stream`)).status).toBe(404);

    const run = async () => {
      gate = Promise.withResolvers();
      const started = await post(body);
      expect(started.status).toBe(202);
      const { runId } = await started.json() as { runId: string };
      const busy = await post(body);
      expect(busy.status).toBe(409);
      expect(await busy.json()).toMatchObject({ runId });

      const stream = await fetch(`${api}/${runId}/stream`);
      gate.resolve();
      const events = await readStream(stream);
      expect(new Set(events.map((e) => e.name))).toEqual(new Set(["progress"]));
      expect(events.at(-1)!.data).toMatchObject({ runId, status: "done", progress: 1 });
      const report = await (await fetch(`${api}/${runId}?trades=1`)).json() as BacktestReport & { trades: BacktestTrade[] };
      return { events, report };
    };
    const { events, report } = await run();
    expect(events.length).toBeGreaterThan(1);
    expect(report).toMatchObject({ status: "done", symbols: [SYMBOL], params: { feeBps: 5, impulseMode: "move" } });
    expect(report.trades.length).toBeGreaterThan(10);
    expect(report.metrics["breakout15m:breaking"].n).toBeGreaterThan(0);

    const again = (await run()).report;
    const bare = (r: typeof report) => ({ ...r, runId: "", trades: r.trades.map((t) => ({ ...t, runId: "" })) });
    expect(bare(again)).toEqual(bare(report));
  } finally {
    await stopDevServer(server);
    gate.resolve();
    archive.close();
    setup.cleanup();
  }
});
