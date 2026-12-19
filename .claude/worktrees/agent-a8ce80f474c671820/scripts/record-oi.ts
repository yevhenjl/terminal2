// Recorders of the two OI fixtures that pin the PRD §8 rules to real Binance behaviour (public REST, no key):
//
//   bun scripts/record-oi.ts alignment   ~11 minutes: /fapi/v1/openInterest at 1 Hz around a 15-minute
//                                        boundary (so three 5-minute boundaries), then openInterestHist 5m / 15m
//                                        -> fixtures/binance/oi-alignment-BTCUSDT.json
//   bun scripts/record-oi.ts limit       seconds: openInterestHist around the 30-day limit
//                                        -> fixtures/binance/oi-limit-BTCUSDT.json
//
// The tests read these files only; nothing here runs in CI.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SYMBOL = "BTCUSDT";
const BASE = "https://fapi.binance.com";
const MIN = 60_000;
const DAY = 86_400_000;
const OUT = join(import.meta.dirname, "..", "fixtures", "binance");

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const write = (file: string, data: unknown) => {
  const path = join(OUT, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data)}\n`);
  console.log("wrote", path);
};

async function get(path: string, params: Record<string, string | number>) {
  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const sentAt = Date.now();
  const res = await fetch(url, { cache: "no-store" });
  return { status: res.status, body: (await res.json()) as unknown, sentAt, receivedAt: Date.now() };
}

const hist = (period: string, params: Record<string, string | number>) =>
  get("/futures/data/openInterestHist", { symbol: SYMBOL, period, ...params });

async function recordAlignment() {
  const nextBoundary15 = Math.ceil((Date.now() + 5.5 * MIN) / (15 * MIN)) * (15 * MIN);
  const start = nextBoundary15 - 5.5 * MIN;
  const end = nextBoundary15 + 5.5 * MIN;
  console.log(`sampling ${new Date(start).toISOString()} .. ${new Date(end).toISOString()}`);
  await sleep(start - Date.now());

  const live: { sentAt: number; receivedAt: number; time: number; openInterest: string }[] = [];
  for (let tick = start; tick < end; tick += 1000) {
    await sleep(tick - Date.now());
    try {
      const r = await get("/fapi/v1/openInterest", { symbol: SYMBOL });
      const b = r.body as { openInterest: string; time: number };
      live.push({ sentAt: r.sentAt, receivedAt: r.receivedAt, time: b.time, openInterest: b.openInterest });
    } catch (error) {
      console.warn("sample failed", String(error));
    }
  }
  console.log(`${live.length} samples`);

  // Binance publishes the newest period late: wait (up to 3 min) until the last 5m boundary is in
  const lastBoundary = Math.floor(end / (5 * MIN)) * (5 * MIN);
  let h5 = await hist("5m", { limit: 12 });
  for (let i = 0; i < 36; i++) {
    const rows = h5.body as { timestamp: number }[];
    if (rows.at(-1)!.timestamp >= lastBoundary) break;
    await sleep(5000);
    h5 = await hist("5m", { limit: 12 });
  }
  const h15 = await hist("15m", { limit: 8 });
  const lastRow = (h5.body as { timestamp: number }[]).at(-1)!.timestamp;
  console.log("last 5m row", lastRow, "wanted", lastBoundary, "seen at", h5.receivedAt);

  write("oi-alignment-BTCUSDT.json", {
    note:
      "Recorded from fapi.binance.com by scripts/record-oi.ts: /fapi/v1/openInterest once a second for 11 minutes around a 15-minute boundary (`live`: local send/receive time and the exchange's own `time`), then /futures/data/openInterestHist for 5m (limit 12) and 15m (limit 8) as sent.",
    symbol: SYMBOL,
    window: { start, end },
    boundaries5m: range(Math.ceil(start / (5 * MIN)) * 5 * MIN, end, 5 * MIN),
    boundaries15m: range(Math.ceil(start / (15 * MIN)) * 15 * MIN, end, 15 * MIN),
    live,
    hist5m: { sentAt: h5.sentAt, receivedAt: h5.receivedAt, rows: h5.body },
    hist15m: { sentAt: h15.sentAt, receivedAt: h15.receivedAt, rows: h15.body },
  });
}

const range = (from: number, to: number, step: number) => {
  const out: number[] = [];
  for (let t = from; t <= to; t += step) out.push(t);
  return out;
};

async function recordLimit() {
  const now = Date.now();
  const cases: Record<string, unknown> = {};
  const record = async (name: string, period: string, params: Record<string, number>) => {
    const r = await hist(period, { limit: 500, ...params });
    const body = r.body;
    cases[name] = {
      period, params: { limit: 500, ...params }, sentAt: r.sentAt, receivedAt: r.receivedAt, status: r.status,
      // a full page is ~500 rows; keep the first and last rows and the count, the error body as is
      ...(Array.isArray(body)
        ? { rowCount: body.length, firstRow: body[0] ?? null, lastRow: body.at(-1) ?? null }
        : { body }),
    };
  };
  await record("pageReachingBeyond30d", "5m", { endTime: now - 30 * DAY + 3 * 3_600_000 });
  await record("endTimeJustInside", "5m", { endTime: now - 30 * DAY + 60_000 });
  await record("endTimeJustOutside", "5m", { endTime: now - 30 * DAY - 60_000 });
  await record("endTime31d", "5m", { endTime: now - 31 * DAY });
  await record("endTime35d15m", "15m", { endTime: now - 35 * DAY });
  await record("endTime31d1h", "1h", { endTime: now - 31 * DAY });
  await record("startTime31d", "5m", { startTime: now - 31 * DAY });
  await record("emptyWindow", "5m", { startTime: now - 10 * DAY + 1000, endTime: now - 10 * DAY + 2000 });
  write("oi-limit-BTCUSDT.json", {
    note:
      "Recorded from fapi.binance.com by scripts/record-oi.ts limit: /futures/data/openInterestHist with endTime / startTime around the 30-day limit (`recordedAt` is the 'now' of the offsets).",
    symbol: SYMBOL,
    recordedAt: now,
    cases,
  });
}

const mode = process.argv[2];
if (mode === "alignment") await recordAlignment();
else if (mode === "limit") await recordLimit();
else {
  console.error("usage: bun scripts/record-oi.ts alignment | limit");
  process.exit(1);
}
