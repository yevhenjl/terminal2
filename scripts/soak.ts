// 24-hour run of M1 (ticket 15, PRD §15): opens the terminal in a browser tab, uses it a little now and then,
// and once a minute records the tab's JS heap, its price latency and the server's /api/health (memory, peak REST
// weight, 418/429).
// Writes data/soak/<start>/samples.jsonl and report.md (rewritten every hour and at the end).
//
//   bun run build && bun run start          # in one terminal: the production server on :3000
//   bun run soak                            # in another: 24 h against http://localhost:3000
//   bun run soak --hours 1 --url http://localhost:3000 --interval 30
//   bun run soak --latency-target 300       # on a VPS near Binance (PRD §15); the default 1000 ms is for a home network
//
// Ctrl+C stops early and still writes the report (a run shorter than asked does not pass). A crashed tab is
// counted (and fails the run) and opened again. On a Mac keep it awake: `caffeinate -i bun run soak`.
// Uses the installed Google Chrome; set PW_BUNDLED_CHROMIUM=1 for Playwright's own Chromium.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "@playwright/test";
import { formatSoakReport, SOAK_TARGETS, summarizeSoak, VPS_PRICE_LATENCY_MS, type SoakSample } from "../lib/soak/summary";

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

async function tabHeapMb(cdp: CDPSession): Promise<number | null> {
  try {
    // what stays after a collection, as a heap snapshot would show: without it the number swings with garbage
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    const used = metrics.find((m) => m.name === "JSHeapUsedSize")?.value;
    return used === undefined ? null : Math.round((used / MB) * 10) / 10;
  } catch {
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

async function churn(page: Page, round: number): Promise<void> {
  try {
    const rows = page.getByTestId("asset-row");
    const count = Math.min(await rows.count(), 15);
    if (count > 0) await rows.nth(round % count).click({ timeout: 10_000 });
    await page.getByTestId(round % 2 === 0 ? "tf-15m" : "tf-5m").click({ timeout: 10_000 });
    if (round % 2 === 0) await page.getByTestId("tf-5m").click({ timeout: 10_000 });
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
  crashed: boolean;
}

/** Opens the terminal in a new page with its CDP session; `crashed` flips when the renderer dies. */
async function openTab(browser: Browser): Promise<Tab> {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const tab: Tab = { page, cdp: null as unknown as CDPSession, crashed: false };
  page.on("crash", () => {
    tab.crashed = true;
    log("the tab crashed");
  });
  await page.goto(url);
  tab.cdp = await page.context().newCDPSession(page);
  await tab.cdp.send("Performance.enable");
  return tab;
}

async function main(): Promise<void> {
  // the script handles Ctrl+C itself: Playwright must not close the browser under a sample in flight
  const browser = await chromium.launch({
    headless: true, handleSIGINT: false, handleSIGTERM: false, ...(process.env.PW_BUNDLED_CHROMIUM ? {} : { channel: "chrome" }),
  });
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
    const sample: SoakSample = {
      at: Date.now(),
      tabHeapMb: tab.crashed ? null : await tabHeapMb(tab.cdp),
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
    };
    samples.push(sample);
    appendFileSync(samplesFile, JSON.stringify(sample) + "\n");
    if (samples.length % 10 === 1) {
      log(`tab ${sample.tabHeapMb} MB, server ${sample.serverRssMb} MB, peak weight ${sample.peakUsedWeight1m}/${sample.weightLimit1m}, 418: ${sample.bans418}, price latency p95 ${sample.priceLatencyP95Ms} ms, ws drops ${sample.wsDrops}, clock ${sample.clockOffsetMs} ms (rtt ${sample.clockRttMs})`);
    }
    if (Date.now() >= nextChurn && !tab.crashed) {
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
  const summary = summarizeSoak(samples, plan, targets);
  log(`done: ${summary.ok ? "PASSED" : "FAILED"}, report in ${reportFile}`);
  process.exitCode = summary.ok ? 0 : 1;
}

main().catch((error) => {
  writeReport();
  console.error(error);
  process.exit(2);
});
