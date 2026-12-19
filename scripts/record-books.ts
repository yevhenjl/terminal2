// Recorder of the Binance + Bybit order book fixtures (ticket 21, PRD §2, §6); public endpoints, no key:
//
//   bun scripts/record-books.ts [SYMBOL] [SECONDS]
//       one session for both exchanges, so their books are of the same moment (the «Сумма» source is checked on it):
//       Binance `<symbol>@depth@100ms` and `<symbol>@rpiDepth@500ms` on /public (combined stream, so every message
//       carries its stream name), Bybit `orderbook.full.{SYMBOL}`; two seconds later the REST snapshots A
//       (`/fapi/v1/depth` limit 1000, `/fapi/v1/rpiDepth` limit 1000, `/v5/market/full_orderbook`); SECONDS (default
//       60) of messages; snapshots B; 5 more seconds, so B's update ids are covered by the streams
//       -> fixtures/binance/book-{SYMBOL}.jsonl and fixtures/bybit/book-{SYMBOL}.jsonl
//
//   bun scripts/record-books.ts --coverage [SYMBOL…]
//       prints how far the 1000-level Binance snapshot reaches from the mid (PRD §2 «Покрытие стакана»), for
//       BTCUSDT ETHUSDT SOLUSDT by default, next to the Bybit full book; writes nothing
//
// Nothing here runs in CI.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Recorder, serializeRecording } from "../lib/fixtures/recording";

const BINANCE_REST = "https://fapi.binance.com";
const BINANCE_WS = "wss://fstream.binance.com/public/stream";
const BYBIT_REST = "https://api.bybit.com";
const BYBIT_WS = "wss://stream.bybit.com/v5/public/linear";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Level = [string, string];

async function getJson(base: string, path: string, params: Record<string, string>): Promise<{ status: number; body: unknown; weight: string | null }> {
  const url = new URL(path, base);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { cache: "no-store" });
  return { status: res.status, body: await res.json(), weight: res.headers.get("x-mbx-used-weight-1m") };
}

async function binanceSnapshot(recorder: Recorder, path: "/fapi/v1/depth" | "/fapi/v1/rpiDepth", symbol: string, label: string) {
  const params = { symbol, limit: "1000" };
  const { status, body, weight } = await getJson(BINANCE_REST, path, params);
  const s = body as { lastUpdateId?: number; bids?: Level[]; asks?: Level[]; code?: number; msg?: string };
  if (status !== 200 || !s.bids || !s.asks) throw new Error(`${path} ${label}: HTTP ${status} ${s.code ?? ""} ${s.msg ?? ""}`);
  recorder.rest(path, params, status, body);
  console.log(`${path} ${label}: lastUpdateId=${s.lastUpdateId} bids=${s.bids.length} asks=${s.asks.length} weight=${weight}`);
}

async function bybitSnapshot(recorder: Recorder, symbol: string, label: string) {
  const params = { category: "linear", symbol };
  const { status, body } = await getJson(BYBIT_REST, "/v5/market/full_orderbook", params);
  const b = body as { retCode: number; retMsg?: string; result?: { u: number; b: unknown[]; a: unknown[] } };
  if (status !== 200 || b.retCode !== 0 || !b.result) throw new Error(`Bybit snapshot ${label}: HTTP ${status}, retCode ${b.retCode} ${b.retMsg ?? ""}`);
  recorder.rest("/v5/market/full_orderbook", params, status, body);
  console.log(`bybit ${label}: u=${b.result.u} bids=${b.result.b.length} asks=${b.result.a.length}`);
}

async function record(symbol: string, seconds: number) {
  const lower = symbol.toLowerCase();
  const streams = [`${lower}@depth@100ms`, `${lower}@rpiDepth@500ms`];
  const binance = new Recorder();
  const bybit = new Recorder();
  const counts = new Map<string, number>();
  const lastU = new Map<string, number>();

  const binanceWs = new WebSocket(`${BINANCE_WS}?streams=${streams.join("/")}`);
  const binanceOpen = new Promise<void>((resolve, reject) => {
    binanceWs.onopen = () => resolve();
    binanceWs.onerror = () => reject(new Error("Binance WebSocket failed"));
  });
  binanceWs.onmessage = (ev) => {
    const frame = JSON.parse(String(ev.data)) as { stream?: string; data?: { u: number; pu: number } };
    if (!frame.stream || !frame.data) return;
    binance.ws(frame.stream, frame.data);
    counts.set(frame.stream, (counts.get(frame.stream) ?? 0) + 1);
    const prev = lastU.get(frame.stream);
    if (prev !== undefined && frame.data.pu !== prev) console.warn(`${frame.stream}: pu ${frame.data.pu} != previous u ${prev}`);
    lastU.set(frame.stream, frame.data.u);
  };

  const topic = `orderbook.full.${symbol}`;
  const bybitWs = new WebSocket(BYBIT_WS);
  const bybitSubscribed = new Promise<void>((resolve, reject) => {
    bybitWs.onerror = () => reject(new Error("Bybit WebSocket failed"));
    bybitWs.onmessage = (ev) => {
      const frame = JSON.parse(String(ev.data)) as { op?: string; success?: boolean; ret_msg?: string; topic?: string; data?: { u: number } };
      if (frame.op === "subscribe") {
        if (frame.success) resolve();
        else reject(new Error(`subscribe refused: ${frame.ret_msg}`));
        return;
      }
      if (frame.topic !== topic) return;
      bybit.ws(topic, frame);
      counts.set(topic, (counts.get(topic) ?? 0) + 1);
      const prev = lastU.get(topic);
      if (prev !== undefined && frame.data && frame.data.u !== prev + 1) console.warn(`${topic}: u jumped ${prev} -> ${frame.data.u}`);
      lastU.set(topic, frame.data?.u ?? prev ?? 0);
    };
  });
  bybitWs.onopen = () => bybitWs.send(JSON.stringify({ op: "subscribe", args: [topic] }));
  const ping = setInterval(() => bybitWs.readyState === WebSocket.OPEN && bybitWs.send(JSON.stringify({ op: "ping" })), 15_000);

  await Promise.all([binanceOpen, bybitSubscribed]);
  console.log(`subscribed ${streams.join(", ")}, ${topic}`);
  await sleep(2000);
  await Promise.all([
    binanceSnapshot(binance, "/fapi/v1/depth", symbol, "A"),
    binanceSnapshot(binance, "/fapi/v1/rpiDepth", symbol, "A"),
    bybitSnapshot(bybit, symbol, "A"),
  ]);
  await sleep(seconds * 1000);
  await Promise.all([
    binanceSnapshot(binance, "/fapi/v1/depth", symbol, "B"),
    binanceSnapshot(binance, "/fapi/v1/rpiDepth", symbol, "B"),
    bybitSnapshot(bybit, symbol, "B"),
  ]);
  await sleep(5000);
  clearInterval(ping);
  binanceWs.close();
  bybitWs.close();

  const root = join(import.meta.dirname, "..", "fixtures");
  for (const [dir, recorder] of [["binance", binance], ["bybit", bybit]] as const) {
    const out = join(root, dir, `book-${symbol}.jsonl`);
    mkdirSync(join(out, ".."), { recursive: true });
    writeFileSync(out, serializeRecording(recorder.finish()));
    console.log(`wrote ${out}`);
  }
  for (const [stream, n] of counts) console.log(`${stream}: ${n} messages, last u=${lastU.get(stream)}`);
}

const pct = (p: number, mid: number) => `${((p / mid - 1) * 100).toFixed(3)}%`;

async function coverage(symbols: string[]) {
  for (const symbol of symbols) {
    for (const path of ["/fapi/v1/depth", "/fapi/v1/rpiDepth"] as const) {
      const { status, body } = await getJson(BINANCE_REST, path, { symbol, limit: "1000" });
      const s = body as { bids?: Level[]; asks?: Level[] };
      if (status !== 200 || !s.bids?.length || !s.asks?.length) {
        console.log(`${symbol} ${path}: HTTP ${status} ${JSON.stringify(body).slice(0, 200)}`);
        continue;
      }
      const mid = (Number(s.bids[0][0]) + Number(s.asks[0][0])) / 2;
      const low = Number(s.bids.at(-1)![0]);
      const high = Number(s.asks.at(-1)![0]);
      const usdt = (side: Level[]) => side.reduce((sum, [p, q]) => sum + Number(p) * Number(q), 0);
      console.log(
        `${symbol} ${path}: mid ${mid}, ${s.bids.length} bids down to ${low} (${pct(low, mid)}), ${s.asks.length} asks up to ${high} (${pct(high, mid)}); ` +
        `bids ${(usdt(s.bids) / 1e6).toFixed(1)}M, asks ${(usdt(s.asks) / 1e6).toFixed(1)}M USDT`,
      );
    }
    const { status, body } = await getJson(BYBIT_REST, "/v5/market/full_orderbook", { category: "linear", symbol });
    const r = (body as { result?: { b: Level[]; a: Level[] } }).result;
    if (status !== 200 || !r?.b.length || !r.a.length) {
      console.log(`${symbol} bybit: HTTP ${status}`);
      continue;
    }
    const mid = (Number(r.b[0][0]) + Number(r.a[0][0])) / 2;
    console.log(`${symbol} bybit full: ${r.b.length} bids down to ${pct(Number(r.b.at(-1)![0]), mid)}, ${r.a.length} asks up to ${pct(Number(r.a.at(-1)![0]), mid)}`);
    await sleep(500);
  }
}

const args = process.argv.slice(2);
const run = args[0] === "--coverage"
  ? coverage(args.slice(1).length ? args.slice(1).map((s) => s.toUpperCase()) : ["BTCUSDT", "ETHUSDT", "SOLUSDT"])
  : record((args[0] ?? "BTCUSDT").toUpperCase(), Number(args[1] ?? 60));
run.catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
