// 24-hour run of M1 (ticket 15, PRD §15): opens the terminal in a browser tab, uses it a little now and then,
// and once a minute records the tab's JS heap, its price latency and the server's /api/health (memory, peak REST
// weight, 418/429).
// Writes data/soak/<start>/samples.jsonl and report.md (rewritten every hour and at the end).
//
//   bun run build && bun run start          # in one terminal: the production server on :3000
//   bun run soak                            # in another: 24 h against http://localhost:3000
//   bun run soak --hours 1 --url http://localhost:3000 --interval 30
//
// Ctrl+C stops early and still writes the report. Uses the installed Google Chrome; set PW_BUNDLED_CHROMIUM=1
// for Playwright's own Chromium.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type CDPSession, type Page } from "@playwright/test";
import { formatSoakReport, summarizeSoak, type SoakSample } from "../lib/soak/summary";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const url = arg("url", "http://localhost:3000").replace(/\/$/, "");
const hours = Number(arg("hours", "24"));
const intervalSec = Number(arg("interval", "60"));
// Every this many minutes the run opens another symbol and flips the timeframe, as a trader would
const churnMin = Number(arg("churn", "10"));
const MB = 1024 * 1024;

const dir = join("data", "soak", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(dir, { recursive: true });
const samplesFile = join(dir, "samples.jsonl");
const reportFile = join(dir, "report.md");
const samples: SoakSample[] = [];

function log(message: string): void {
  console.log(`${new Date().toISOString()} ${message}`);
}

async function tabHeapMb(cdp: CDPSession): Promise<number | null> {
  try {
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
  const summary = summarizeSoak(samples);
  writeFileSync(reportFile, formatSoakReport(summary));
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2));
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, ...(process.env.PW_BUNDLED_CHROMIUM ? {} : { channel: "chrome" }) });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on("crash", () => log("the tab crashed"));
  await page.goto(url);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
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
    const h = await health();
    const sample: SoakSample = {
      at: Date.now(),
      tabHeapMb: await tabHeapMb(cdp),
      serverRssMb: h?.memory?.rssMb ?? null,
      serverHeapMb: h?.memory?.heapUsedMb ?? null,
      peakUsedWeight1m: h?.rest?.peakUsedWeight1m ?? null,
      weightLimit1m: h?.rest?.weightLimit1m ?? null,
      bans418: h?.rest?.bans418 ?? null,
      rateLimited429: h?.rest?.rateLimited429 ?? null,
      healthStatus: h?.status ?? null,
      priceLatencyP95Ms: await priceLatencyP95(page),
    };
    samples.push(sample);
    appendFileSync(samplesFile, JSON.stringify(sample) + "\n");
    if (samples.length % 10 === 1) {
      log(`tab ${sample.tabHeapMb} MB, server ${sample.serverRssMb} MB, peak weight ${sample.peakUsedWeight1m}/${sample.weightLimit1m}, 418: ${sample.bans418}, price latency p95 ${sample.priceLatencyP95Ms} ms`);
    }
    if (Date.now() >= nextChurn) {
      await churn(page, round++);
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
  await browser.close();
  const summary = summarizeSoak(samples);
  log(`done: ${summary.ok ? "PASSED" : "FAILED"}, report in ${reportFile}`);
  process.exitCode = summary.ok ? 0 : 1;
}

main().catch((error) => {
  writeReport();
  console.error(error);
  process.exit(2);
});
