// 24-hour run (tickets 15 and 36, PRD §15): opens the terminal in a browser tab with everything of M2 switched on
// (VWAP, Fib grid, order book strip, heatmap, HTF levels), uses it a little now and then, and once a minute records
// the tab's JS heap with the order book's Web Worker, its price latency, the state of the order book and the server's
// /api/health (memory, peak REST weight, 418/429). Before each use it measures the chart's FPS while zooming, in a
// headless Chrome that may draw without the GPU, at twice the CSS pixels as on a Retina screen (`--dpr 1` for a plain one).
// Writes data/soak/<start>/samples.jsonl and report.md (rewritten every hour and at the end).
//
//   bun run build && bun run start          # in one terminal: the production server on :3000
//   bun run soak                            # in another: 24 h against http://localhost:3000
//   bun run soak --hours 1 --url http://localhost:3000 --interval 30
//   bun run soak --latency-target 300       # on a VPS near Binance (PRD §15); the default 1000 ms is for a home network
//
// Ctrl+C stops early and still writes the report (a run shorter than asked does not pass). A crashed tab is
// counted (and fails the run) and opened again. On a Mac keep it awake: `caffeinate -i bun run soak`.
// The chart's switches it turned on are put back at the end, those the trader changed meanwhile excepted; until then
// they are in data/soak/<start>/settings-before.json, and the next run puts them back if this one could not. The open
// symbol and timeframe stay where the run left them.
// Uses the installed Google Chrome; set PW_BUNDLED_CHROMIUM=1 for Playwright's own Chromium.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "@playwright/test";
import { settingsToPutBack } from "../lib/soak/settings";
import { formatSoakReport, SOAK_TARGETS, summarizeSoak, VPS_PRICE_LATENCY_MS, type SoakSample } from "../lib/soak/summary";
import type { Settings } from "../lib/types";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function positive(name: string, fallback: string): number {
  const value = Number(arg(name, fallback));
  if (!(value > 0)) {
    console.error(`--${name} must be a positive number\nusage: bun run soak [--hours 24] [--interval 60] [--churn 10] [--latency-target 1000] [--dpr 2] [--url http://localhost:3000]`);
    process.exit(64);
  }
  return value;
}

const url = arg("url", "http://localhost:3000").replace(/\/$/, "");
const hours = positive("hours", "24");
const intervalSec = positive("interval", "60");
// Every this many minutes the run opens another symbol and flips the timeframe, as a trader would
const churnMin = positive("churn", "10");
const dpr = positive("dpr", "2");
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
writeFileSync(join(dir, "plan.json"), JSON.stringify({ plan, targets, url, churnMin, dpr }, null, 2));

function log(message: string): void {
  console.log(`${new Date().toISOString()} ${message}`);
}

/** `work`, or an error once it took longer than `ms`: a renderer that hangs answers nothing, and the run must go on. */
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms / 1000} s`)), ms); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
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

  get count(): number {
    return this.sessions.size;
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
    const answer = new Promise<T>((resolve, reject) => {
      this.waiting.set(id, (result) => (result === undefined ? reject(new Error(`${method} failed`)) : resolve(result as T)));
    });
    try {
      const sent = this.cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method }) });
      const [result] = await within(10_000, `${method} of a worker`, Promise.all([answer, sent]));
      return result;
    } finally {
      this.waiting.delete(id);
    }
  }
}

/** Heap of the page and of its workers, MB. */
async function tabHeap({ cdp, workers }: Tab, bookLive: boolean): Promise<{ total: number; workers: number }> {
  // what stays after a collection, as a heap snapshot would show: without it the number swings with garbage
  await cdp.send("HeapProfiler.collectGarbage");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const used = metrics.find((m) => m.name === "JSHeapUsedSize")?.value;
  if (used === undefined) throw new Error("no JSHeapUsedSize");
  // a live book without its worker is a reading that failed, not a worker of 0 MB
  if (bookLive && workers.count === 0) throw new Error("the order book's worker is not attached");
  const inWorkers = await workers.usedBytes();
  return { total: toMb(used + inWorkers), workers: toMb(inWorkers) };
}

interface HealthPart {
  status?: string;
  memory?: { rssMb?: number; heapUsedMb?: number; heapTotalMb?: number; newSpaceMb?: number; externalMb?: number };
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
  const raw = await page.getByTestId("connection").getAttribute("data-latency-p95", { timeout: 5000 });
  return raw === null || raw === "" ? null : Number(raw);
}

/** Frames a second over 3 s of zooming the chart with the wheel (PRD §15: ≥ 50 with the order book and the Fib grid). */
async function chartFps(page: Page): Promise<number | null> {
  const box = await page.getByTestId("candle-chart").boundingBox({ timeout: 5000 });
  if (!box) return null;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  const frames = page.evaluate(() => new Promise<number>((resolve) => {
    let count = 0;
    const start = performance.now();
    const tick = () => {
      count++;
      const elapsed = performance.now() - start;
      if (elapsed < 3000) requestAnimationFrame(tick);
      else resolve((count * 1000) / elapsed);
    };
    requestAnimationFrame(tick);
  }));
  const zoom = async () => {
    for (let i = 0; i < 30; i++) {
      await page.mouse.wheel(0, i % 2 === 0 ? -120 : 120);
      await page.waitForTimeout(90);
    }
  };
  // together, so that a tab that dies meanwhile fails both in one place
  const [fps] = await Promise.all([frames, zoom()]);
  return Math.round(fps * 10) / 10;
}

const bookStatus = (page: Page) => page.getByTestId("candle-chart").getAttribute("data-book-status", { timeout: 5000 });

/** What the run changes in the trader's settings: the values before it and the ones it set. */
interface SwitchedSettings {
  url: string;
  before: Partial<Settings>;
  set: Partial<Settings>;
}

const SWITCHED_FILE = "settings-before.json";

async function getSettings(): Promise<Settings> {
  const res = await fetch(`${url}/api/settings`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`/api/settings answered ${res.status}`);
  return (await res.json()) as Settings;
}

async function putSettings(patch: Partial<Settings>): Promise<void> {
  const res = await fetch(`${url}/api/settings`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch), signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`/api/settings answered ${res.status}`);
}

/** Turns on everything M2 draws on the chart; the values before go to a file first, so no exit can lose them. */
async function switchOnM2(): Promise<void> {
  const { fibShow, bookShow, bookSource, heatmap, htfLevels, vwap } = await getSettings();
  const set: Partial<Settings> = {
    fibShow: true, bookShow: true, heatmap: { "1m": true, "5m": true, "15m": true, "1h": true, "4h": true },
    // a book of Bybit alone would be absent for the symbols it does not list
    bookSource: "sum", htfLevels: htfLevels === "off" ? "1d" : htfLevels, vwap: { ...vwap, session: true, bands: true },
  };
  const switched: SwitchedSettings = { url, before: { fibShow, bookShow, bookSource, heatmap, htfLevels, vwap }, set };
  writeFileSync(join(dir, SWITCHED_FILE), JSON.stringify(switched, null, 2));
  await putSettings(set);
}

/** Puts back what `switchOnM2` of the run in `runDir` changed, except what the trader has changed since. */
async function putBack(runDir: string): Promise<void> {
  const file = join(runDir, SWITCHED_FILE);
  if (!existsSync(file)) return;
  const { url: of, before, set } = JSON.parse(readFileSync(file, "utf8")) as SwitchedSettings;
  if (of !== url) return;
  const now = await getSettings();
  const patch = settingsToPutBack(before, set, now);
  if (Object.keys(patch).length > 0) await putSettings(patch);
  rmSync(file);
}

/** Earlier runs that were killed before they could put the settings back, the newest first: each saw the state it changed. */
async function putBackEarlierRuns(): Promise<void> {
  const root = join("data", "soak");
  for (const run of readdirSync(root).sort().reverse()) {
    if (join(root, run) !== dir && existsSync(join(root, run, SWITCHED_FILE))) await putBack(join(root, run));
  }
}

async function finishSettings(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await putBack(dir);
    } catch (error) {
      if (attempt === 3) {
        log(`the chart's switches were not put back (${String(error)}): they are in ${join(dir, SWITCHED_FILE)}, the next run will do it`);
        return;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function churn(page: Page, round: number): Promise<void> {
  const rows = page.getByTestId("asset-row");
  const count = Math.min(await rows.count(), 15);
  if (count > 0) await rows.nth(round % count).click({ timeout: 5000 });
  for (const tf of round % 2 === 0 ? ["15m", "5m"] : ["5m"]) {
    await page.getByTestId("tf-current").click({ timeout: 5000 });
    await page.getByTestId(`tf-${tf}`).click({ timeout: 5000 });
  }
  // a look at «Рекомендуемые»
  await page.locator("body").press("r");
  await page.getByTestId("recommended-panel").waitFor({ timeout: 5000 });
  await page.keyboard.press("Escape");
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
  /** The renderer died or does not answer: the next round opens the page again. */
  dead: boolean;
}

let crashes = 0;

function bury(tab: Tab, why: string): void {
  if (tab.dead) return;
  tab.dead = true;
  crashes++;
  log(why);
}

/** Opens the terminal in a new page with its CDP session; closes the page again when it does not load. */
async function openTab(browser: Browser): Promise<Tab> {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: dpr });
  try {
    const cdp = await page.context().newCDPSession(page);
    const tab: Tab = { page, cdp, workers: new Workers(cdp), dead: false };
    page.on("crash", () => bury(tab, "the tab crashed"));
    await cdp.send("Performance.enable");
    await tab.workers.attach();
    await page.goto(url);
    return tab;
  } catch (error) {
    await closePage(page);
    throw error;
  }
}

const closePage = (page: Page) => within(10_000, "closing the page", page.close()).catch(() => {});

/** One reading of the tab: null when it failed; a tab that does not answer at all counts as crashed. */
async function read<T>(tab: Tab, what: string, work: () => Promise<T>): Promise<T | null> {
  if (tab.dead) return null;
  try {
    return await within(30_000, what, work());
  } catch (error) {
    log(`${what} was not read: ${String(error)}`);
    const answers = await within(10_000, "the page", tab.page.evaluate(() => true)).catch(() => false);
    if (!answers) bury(tab, "the tab does not answer");
    return null;
  }
}

let stopping = false;
/** The first signal ends the run after the step in progress, the second one at once; both leave the report and the settings. */
function onSignal(): void {
  if (!stopping) {
    stopping = true;
    return;
  }
  writeReport();
  void finishSettings().finally(() => process.exit(130));
}

async function run(browser: Browser): Promise<void> {
  let tab = await openTab(browser);
  log(`soak: ${url}, ${hours} h, a sample every ${intervalSec} s, writing to ${dir}`);

  const endAt = Date.now() + hours * 3_600_000;
  let nextChurn = Date.now() + churnMin * 60_000;
  let nextReport = Date.now() + 3_600_000;
  let round = 0;
  while (!stopping && Date.now() < endAt) {
    // the symbol has been open for a while by then
    const using = Date.now() >= nextChurn;
    if (tab.dead) {
      await closePage(tab.page);
      try {
        tab = await openTab(browser);
        log("the tab is open again");
      } catch (error) {
        log(`could not open the tab again: ${String(error)}`);
      }
    }
    const h = await health();
    const book = await read(tab, "the order book's state", () => bookStatus(tab.page));
    // before the forced collection below, and once early on, so a short run has it too
    const fps = using || samples.length === 2 ? await read(tab, "FPS", () => chartFps(tab.page)) : null;
    const heap = await read(tab, "the tab's heap", () => tabHeap(tab, book === "live"));
    const sample: SoakSample = {
      at: Date.now(),
      tabHeapMb: heap?.total ?? null,
      workerHeapMb: heap?.workers ?? null,
      serverRssMb: h?.memory?.rssMb ?? null,
      serverHeapMb: h?.memory?.heapUsedMb ?? null,
      serverHeapTotalMb: h?.memory?.heapTotalMb ?? null,
      serverNewSpaceMb: h?.memory?.newSpaceMb ?? null,
      serverExternalMb: h?.memory?.externalMb ?? null,
      load1: Math.round(loadavg()[0] * 10) / 10,
      peakUsedWeight1m: h?.rest?.peakUsedWeight1m ?? null,
      weightLimit1m: h?.rest?.weightLimit1m ?? null,
      bans418: h?.rest?.bans418 ?? null,
      rateLimited429: h?.rest?.rateLimited429 ?? null,
      healthStatus: h?.status ?? null,
      priceLatencyP95Ms: await read(tab, "the price latency", () => priceLatencyP95(tab.page)),
      tabCrashes: crashes,
      wsDrops: h?.ws ? h.ws.reduce((sum, w) => sum + (w.drops ?? 0), 0) : null,
      clockOffsetMs: h?.clock?.offsetMs ?? null,
      clockRttMs: h?.clock?.rttMs ?? null,
      bookStatus: book,
      fps,
    };
    samples.push(sample);
    appendFileSync(samplesFile, JSON.stringify(sample) + "\n");
    if (samples.length % 10 === 1) {
      log(`tab ${sample.tabHeapMb} MB (workers ${sample.workerHeapMb}), book ${sample.bookStatus}, last FPS ${samples.findLast((x) => x.fps != null)?.fps ?? "—"}, server ${sample.serverRssMb} MB, peak weight ${sample.peakUsedWeight1m}/${sample.weightLimit1m}, 418: ${sample.bans418}, price latency p95 ${sample.priceLatencyP95Ms} ms, ws drops ${sample.wsDrops}, clock ${sample.clockOffsetMs} ms (rtt ${sample.clockRttMs})`);
    }
    if (using && !tab.dead) {
      await read(tab, "the use of the page", () => churn(tab.page, round++));
      nextChurn = Date.now() + churnMin * 60_000;
    }
    if (Date.now() >= nextReport) {
      writeReport();
      nextReport = Date.now() + 3_600_000;
    }
    const wake = Date.now() + intervalSec * 1000;
    while (!stopping && Date.now() < wake) await new Promise((r) => setTimeout(r, 500));
  }
}

async function main(): Promise<void> {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, onSignal);
  let browser: Browser | null = null;
  try {
    // the script handles Ctrl+C itself: Playwright must not close the browser under a sample in flight
    browser = await chromium.launch({
      headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      ...(process.env.PW_BUNDLED_CHROMIUM ? {} : { channel: "chrome" }),
    });
    await putBackEarlierRuns();
    await switchOnM2();
    await run(browser);
  } finally {
    writeReport();
    // the settings after the browser: its page would not hear of them and could save its own
    if (browser) await within(20_000, "closing the browser", browser.close()).catch(() => {});
    await finishSettings();
  }
  const summary = summarizeSoak(samples, plan, targets);
  log(`done: ${summary.ok ? "PASSED" : "FAILED"}, report in ${reportFile}`);
  process.exit(summary.ok ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
