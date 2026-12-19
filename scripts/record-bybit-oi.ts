// Recorder of the Bybit OI fixtures (ticket 11, PRD §2, ADR-0001); public endpoints, no key:
//
//   bun scripts/record-bybit-oi.ts   ~7 minutes: the `tickers.{symbol}` stream of a few symbols from 5.5 minutes
//                                    before a 5-minute boundary to 1 minute after it, then
//                                    /v5/market/open-interest (5min) of the same symbols, and instruments-info
//                                    -> fixtures/bybit/oi-tickers-vs-rest.json, fixtures/bybit/instruments-linear.json
//
// The tests read these files only; nothing here runs in CI.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const REST = "https://api.bybit.com";
const WS = "wss://stream.bybit.com/v5/public/linear";
// Liquid, mid and a 1000-prefixed contract
const SYMBOLS = ["BTCUSDT", "ETHUSDT", "1000PEPEUSDT"];
const MIN = 60_000;
const OUT = join(import.meta.dirname, "..", "fixtures", "bybit");

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const write = (file: string, data: unknown) => {
  const path = join(OUT, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data)}\n`);
  console.log("wrote", path);
};

async function get(path: string, params: Record<string, string | number>) {
  const url = new URL(path, REST);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const sentAt = Date.now();
  const res = await fetch(url, { cache: "no-store" });
  return { status: res.status, body: (await res.json()) as { retCode: number; result: Record<string, unknown> }, sentAt, receivedAt: Date.now() };
}

async function recordInstruments() {
  const list: Record<string, unknown>[] = [];
  let cursor = "";
  for (let page = 0; page < 20; page++) {
    const r = await get("/v5/market/instruments-info", { category: "linear", limit: 1000, ...(cursor && { cursor }) });
    const result = r.body.result as { list: Record<string, unknown>[]; nextPageCursor?: string };
    // only the fields the mapping reads: the full answer is several MB
    for (const i of result.list) {
      list.push({ symbol: i.symbol, contractType: i.contractType, status: i.status, baseCoin: i.baseCoin, quoteCoin: i.quoteCoin });
    }
    if (!result.nextPageCursor) break;
    cursor = result.nextPageCursor;
  }
  write("instruments-linear.json", {
    note: "Recorded from api.bybit.com by scripts/record-bybit-oi.ts: /v5/market/instruments-info?category=linear, every page, trimmed to the fields the Binance ↔ Bybit mapping reads; `result` is one merged page.",
    recordedAt: Date.now(),
    result: { category: "linear", list, nextPageCursor: "" },
  });
}

async function recordTickersVsRest() {
  const boundary = Math.ceil((Date.now() + 5.6 * MIN) / (5 * MIN)) * (5 * MIN);
  const start = boundary - 5.5 * MIN;
  const end = boundary + 1 * MIN;
  console.log(`streaming ${new Date(start).toISOString()} .. ${new Date(end).toISOString()}`);
  await sleep(start - Date.now());

  const frames: { receivedAt: number; frame: unknown }[] = [];
  const ws = new WebSocket(WS);
  const ping = setInterval(() => ws.send(JSON.stringify({ op: "ping" })), 20_000);
  ws.onopen = () => ws.send(JSON.stringify({ op: "subscribe", args: SYMBOLS.map((s) => `tickers.${s}`) }));
  ws.onmessage = (ev) => {
    const frame = JSON.parse(String(ev.data)) as { topic?: string };
    if (frame.topic?.startsWith("tickers.")) frames.push({ receivedAt: Date.now(), frame });
  };
  await sleep(end - Date.now());
  clearInterval(ping);
  ws.close();
  console.log(`${frames.length} frames`);

  // Bybit may publish the newest period late: wait (up to 3 min) until the boundary row is in
  const rest: Record<string, unknown> = {};
  for (const symbol of SYMBOLS) {
    let r = await get("/v5/market/open-interest", { category: "linear", symbol, intervalTime: "5min", limit: 6 });
    for (let i = 0; i < 36; i++) {
      const list = (r.body.result.list ?? []) as { timestamp: string }[];
      if (list.some((row) => Number(row.timestamp) >= boundary)) break;
      await sleep(5000);
      r = await get("/v5/market/open-interest", { category: "linear", symbol, intervalTime: "5min", limit: 6 });
    }
    rest[symbol] = { sentAt: r.sentAt, receivedAt: r.receivedAt, body: r.body };
  }

  write("oi-tickers-vs-rest.json", {
    note: "Recorded by scripts/record-bybit-oi.ts: the `tickers` stream (frames as sent, with local receive time) from 5.5 min before a 5-minute boundary to 1 min after it, then /v5/market/open-interest intervalTime=5min limit=6 per symbol (answers as sent).",
    symbols: SYMBOLS,
    boundary,
    window: { start, end },
    frames,
    rest,
  });
}

await recordInstruments();
await recordTickersVsRest();
