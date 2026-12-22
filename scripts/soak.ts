// 24-hour run (tickets 15 and 36, PRD §15): opens the terminal in a browser tab with everything of M2 switched on
// (VWAP, Fib grid, order book strip, heatmap, HTF levels), uses it a little now and then, and once a minute records
// the tab's JS heap with the order book's Web Worker, its price latency, the state of the order book and the server's
// /api/health (memory, peak REST weight, 418/429). Before each use it measures the chart's FPS while zooming.
// Writes data/soak/<start>/samples.jsonl and report.md (rewritten every hour and at the end).
//
//   bun run build && bun run start          # in one terminal: the production server on :3000
//   bun run soak                            # in another: 24 h against http://localhost:3000
//   bun run soak --hours 1 --url http://localhost:3000 --interval 30
//   bun run soak --latency-target 300       # on a VPS near Binance (PRD §15); the default 1000 ms is for a home network
//
// Ctrl+C stops early and still writes the report (a run shorter than asked does not pass). A crashed tab is
// counted (and fails the run) and opened again. On a Mac keep it awake: `caffeinate -i bun run soak`.
// The chart's switches it turned on are put back at the end; the open symbol and timeframe stay where the run left them.
// Uses the installed Google Chrome; set PW_BUNDLED_CHROMIUM=1 for Playwright's own Chromium.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "@playwright/test";
import { formatSoakReport, SOAK_TARGETS, summarizeSoak, VPS_PRICE_LATENCY_MS, type SoakSample } from "../lib/soak/summary";
import type { Settings } from "../lib/types";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function positive(name: string, fallback: string): number {
  const value = Number(arg(name, fallback));
  if (!(value > 0)) {
    console.error(`--${name} must be a positive number\nusage: bun run soak [--hours 24] [--interval 60] [--churn 10] [--latency-target 1000] [--url http://localhost:3000]`);
    process.exit(64);
  }
  return value;
}

const url = arg("url", "http://localhost:3000").replace(/\/$/, "");
const hours = positive("hours", "24");
const intervalSec = positive("interval", "60");
// Every this many minutes the run opens another symbol and flips the timeframe, as a trader would
const churnMin = positive("churn", "10");
const plan = { hours, intervalSec };
const targets = { ...SOAK_TARGETS, priceLatencyMs: positive("latency-target", String(SOAK_TARGETS.priceLatencyMs)) };
if (targets.priceLatencyMs < VPS_PRICE_LATENCY_MS) console.warn(`note: the latency target is below the VPS one (${VPS_PRICE_LATENCY_MS} ms)`);
const MB = 1024 * 1024;

const dir = join("data", "soak", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(dir, { recursive: true });
const samplesFile = join(dir, "samples.jsonl");
const reportFile = join(dir, "report.md");
const samples: SoakSample[] = [];
// what was asked, so `bun run soak:report` judges the run by the same plan
writeFileSync(join(dir, "plan.json"), JSON.stringify({ plan, targets, url, churnMin }, null, 2));

function log(message: string): void {
  console.log(`${new Date().toISOString()} ${message}`);
}

const toMb = (bytes: number) => Math.round((bytes / MB) * 10) / 10;

/** The page's Web Workers over CDP: the order book lives in one, and the page's own metrics leave its heap out. */
class Workers {
  private readonly sessions = new Set<string>();
  private readonly waiting = new Map<number, (result: unknown) => void>();
  private nextId = 1;

  constructor(private readonly cdp: CDPSession) {
    cdp.on("Target.attachedToTarget", ({ sessionId, targetInfo }) => { if (targetInfo.type === "worker") this.sessions.add(sessionId); });
    cdp.on("Target.detachedFromTarget", ({ sessionId }) => { this.sessions.delete(sessionId); });
    cdp.on("Target.receivedMessageFromTarget", ({ message }) => {
      const { id, result } = JSON.parse(message) as { id?: number; result?: unknown };
      if (id === undefined) return;
      this.waiting.get(id)?.(result);
      this.waiting.delete(id);
    });
  }

  /** Playwright's own session is flattened; this one is not, so it can talk to the workers through the page's. */
  attach(): Promise<unknown> {
    return this.cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  }

  /** Bytes used by all of them after a collection, typed arrays (the heatmap) included. */
  async usedBytes(): Promise<number> {
    let sum = 0;
    for (const session of [...this.sessions]) {
      await this.send(session, "HeapProfiler.collectGarbage");
      const usage = await this.send<{ usedSize: number; backingStorageSize?: number }>(session, "Runtime.getHeapUsage");
      sum += usage.usedSize + (usage.backingStorageSize ?? 0);
    }
    return sum;
  }

  private async send<T>(sessionId: string, method: string): Promise<T> {
    const id = this.nextId++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${method}: the worker did not answer`)), 10_000);
      this.waiting.set(id, (result) => (result === undefined ? reject(new Error(`${method} failed`)) : resolve(result as T)));
    });
    try {
      await this.cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method }) });
      return await answer;
    } finally {
      clearTimeout(timer);
      this.waiting.delete(id);
    }
  }
}

/** Heap of the page and of its workers, MB; null when either could not be read. */
async function tabHeap({ cdp, workers }: Tab): Promise<{ total: number; workers: number } | null> {
  try {
    // what stays after a collection, as a heap snapshot would show: without it the number swings with garbage
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    const used = metrics.find((m) => m.name === "JSHeapUsedSize")?.value;
    if (used === undefined) return null;
    const inWorkers = await workers.usedBytes();
    return { total: toMb(used + inWorkers), workers: toMb(inWorkers) };
  } catch (error) {
    log(`the tab's heap was not read: ${String(error)}`);
    return null;
  }
}

interface HealthPart {
  status?: string;
  memory?: { rssMb?: number; heapUsedMb?: number };
  rest?: { peakUsedWeight1m?: number; weightLimit1m?: number; bans418?: number; rateLimited429?: number };
  ws?: { drops?: number }[];
  clock?: { offsetMs?: number | null; rttMs?: number | null };
}

async function health(): Promise<HealthPart | null> {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? ((await res.json()) as HealthPart) : null;
  } catch {
    return null;
  }
}

/** p95 of the price latency the page shows on its connection indicator (PRD §15). */
async function priceLatencyP95(page: Page): Promise<number | null> {
  try {
    const raw = await page.getByTestId("connection").getAttribute("data-latency-p95", { timeout: 5000 });
    return raw === null || raw === "" ? null : Number(raw);
  } catch {
    return null;
  }
}

/** Frames a second over 3 s of zooming the chart with the wheel (PRD §15: ≥ 50 with the order book and the Fib grid). */
async function chartFps(page: Page): Promise<number | null> {
  try {
    const box = await page.getByTestId("candle-chart").boundingBox({ timeout: 5000 });
    if (!box) return null;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
    const fps = page.evaluate(() => new Promise<number>((resolve) => {
      let frames = 0;
      const start = performance.now();
      const tick = () => {
        frames++;
        const elapsed = performance.now() - start;
        if (elapsed < 3000) requestAnimationFrame(tick);
        else resolve((frames * 1000) / elapsed);
      };
      requestAnimationFrame(tick);
    }));
    for (let i = 0; i < 30; i++) {
      await page.mouse.wheel(0, i % 2 === 0 ? -120 : 120);
      await page.waitForTimeout(90);
    }
    return Math.round((await fps) * 10) / 10;
  } catch (error) {
    log(`FPS was not measured: ${String(error)}`);
    return null;
  }
}

async function bookStatus(page: Page): Promise<string | null> {
  try {
    return (await page.getByTestId("candle-chart").getAttribute("data-book-status", { timeout: 5000 })) ?? null;
  } catch {
    return null;
  }
}

type ChartSwitches = Pick<Settings, "fibShow" | "bookShow" | "heatmap" | "htfLevels" | "vwap">;

async function putSettings(patch: Partial<Settings>): Promise<void> {
  const res = await fetch(`${url}/api/settings`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch), signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`/api/settings answered ${res.status}`);
}

/** Turns on everything M2 draws on the chart and returns what was set before. */
async function switchOnM2(): Promise<ChartSwitches> {
  const { fibShow, bookShow, heatmap, htfLevels, vwap } = (await (await fetch(`${url}/api/settings`)).json()) as Settings;
  await putSettings({
    fibShow: true, bookShow: true, heatmap: { "1m": true, "5m": true, "15m": true, "1h": true },
    htfLevels: htfLevels === "off" ? "1d" : htfLevels, vwap: { ...vwap, session: true, bands: true },
  });
  return { fibShow, bookShow, heatmap, htfLevels, vwap };
}

async function churn(page: Page, round: number): Promise<void> {
  try {
    const rows = page.getByTestId("asset-row");
    const count = Math.min(await rows.count(), 15);
    if (count > 0) await rows.nth(round % count).click({ timeout: 10_000 });
    await page.getByTestId(round % 2 === 0 ? "tf-15m" : "tf-5m").click({ timeout: 10_000 });
    if (round % 2 === 0) await page.getByTestId("tf-5m").click({ timeout: 10_000 });
    // a look at «Рекомендуемые»
    await page.locator("body").press("r");
    await page.getByTestId("recommended-panel").waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
  } catch (error) {
    log(`churn failed: ${String(error)}`);
  }
}

function writeReport(): void {
  if (samples.length === 0) return;
  const summary = summarizeSoak(samples, plan, targets);
  writeFileSync(reportFile, formatSoakReport(summary));
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2));
}

interface Tab {
  page: Page;
  cdp: CDPSession;
  workers: Workers;
  crashed: boolean;
}

/** Opens the terminal in a new page with its CDP session; `crashed` flips when the renderer dies. */
async function openTab(browser: Browser): Promise<Tab> {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const cdp = await page.context().newCDPSession(page);
  const tab: Tab = { page, cdp, workers: new Workers(cdp), crashed: false };
  page.on("crash", () => {
    tab.crashed = true;
    log("the tab crashed");
  });
  await cdp.send("Performance.enable");
  await tab.workers.attach();
  await page.goto(url);
  return tab;
}

async function main(): Promise<void> {
  // the script handles Ctrl+C itself: Playwright must not close the browser under a sample in flight
  const browser = await chromium.launch({
    headless: true, handleSIGINT: false, handleSIGTERM: false, ...(process.env.PW_BUNDLED_CHROMIUM ? {} : { channel: "chrome" }),
  });
  const before = await switchOnM2();
  let tab = await openTab(browser);
  let crashes = 0;
  log(`soak: ${url}, ${hours} h, a sample every ${intervalSec} s, writing to ${dir}`);

  let stopping = false;
  const stop = () => { stopping = true; };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const endAt = Date.now() + hours * 3_600_000;
  let nextChurn = Date.now() + churnMin * 60_000;
  let nextReport = Date.now() + 3_600_000;
  let round = 0;
  while (!stopping && Date.now() < endAt) {
    // measured right before the next use, so the symbol has been open for a while
    const using = Date.now() >= nextChurn;
    if (tab.crashed) {
      crashes++;
      await tab.page.close().catch(() => {});
      try {
        tab = await openTab(browser);
        log("the tab is open again");
      } catch (error) {
        log(`could not open the tab again: ${String(error)}`);
      }
    }
    const h = await health();
    const heap = tab.crashed ? null : await tabHeap(tab);
    const sample: SoakSample = {
      at: Date.now(),
      tabHeapMb: heap?.total ?? null,
      workerHeapMb: heap?.workers ?? null,
      serverRssMb: h?.memory?.rssMb ?? null,
      serverHeapMb: h?.memory?.heapUsedMb ?? null,
      peakUsedWeight1m: h?.rest?.peakUsedWeight1m ?? null,
      weightLimit1m: h?.rest?.weightLimit1m ?? null,
      bans418: h?.rest?.bans418 ?? null,
      rateLimited429: h?.rest?.rateLimited429 ?? null,
      healthStatus: h?.status ?? null,
      priceLatencyP95Ms: tab.crashed ? null : await priceLatencyP95(tab.page),
      tabCrashes: crashes,
      wsDrops: h?.ws ? h.ws.reduce((sum, w) => sum + (w.drops ?? 0), 0) : null,
      clockOffsetMs: h?.clock?.offsetMs ?? null,
      clockRttMs: h?.clock?.rttMs ?? null,
      bookStatus: tab.crashed ? null : await bookStatus(tab.page),
      fps: using && !tab.crashed ? await chartFps(tab.page) : null,
    };
    samples.push(sample);
    appendFileSync(samplesFile, JSON.stringify(sample) + "\n");
    if (samples.length % 10 === 1) {
      log(`tab ${sample.tabHeapMb} MB (workers ${sample.workerHeapMb}), book ${sample.bookStatus}, last FPS ${samples.findLast((s) => s.fps != null)?.fps ?? "—"}, server ${sample.serverRssMb} MB, peak weight ${sample.peakUsedWeight1m}/${sample.weightLimit1m}, 418: ${sample.bans418}, price latency p95 ${sample.priceLatencyP95Ms} ms, ws drops ${sample.wsDrops}, clock ${sample.clockOffsetMs} ms (rtt ${sample.clockRttMs})`);
    }
    if (using && !tab.crashed) {
      await churn(tab.page, round++);
      nextChurn = Date.now() + churnMin * 60_000;
    }
    if (Date.now() >= nextReport) {
      writeReport();
      nextReport = Date.now() + 3_600_000;
    }
    const wake = Date.now() + intervalSec * 1000;
    while (!stopping && Date.now() < wake) await new Promise((r) => setTimeout(r, 500));
  }

  writeReport();
  await browser.close().catch(() => {});
  await putSettings(before).catch((error: unknown) => log(`the chart's switches were not put back: ${String(error)}`));
  const summary = summarizeSoak(samples, plan, targets);
  log(`done: ${summary.ok ? "PASSED" : "FAILED"}, report in ${reportFile}`);
  process.exitCode = summary.ok ? 0 : 1;
}

main().catch((error) => {
  writeReport();
  console.error(error);
  process.exit(2);
});
