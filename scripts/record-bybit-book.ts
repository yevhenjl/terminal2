// Recorder of the Bybit full order book fixture (ticket 20, PRD §2, §6; ADR-0001); public endpoints, no key:
//
//   bun scripts/record-bybit-book.ts [SYMBOL] [SECONDS]
//       subscribes `orderbook.full.{SYMBOL}` (default BTCUSDT), takes the REST snapshot
//       /v5/market/full_orderbook two seconds later (snapshot A), keeps every delta for SECONDS (default 60),
//       takes snapshot B and keeps 5 more seconds of deltas, so B's update id is covered by the stream
//       -> fixtures/bybit/book-{SYMBOL}.jsonl (the recording format of lib/fixtures/recording.ts)
//
// The unit tests rebuild the book from A plus the deltas and compare it with B; with FIXTURES=1 the browser's book
// strip replays the same file (A through /api/depth, the deltas through /api/fixtures/stream). Nothing here runs in CI.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Recorder, serializeRecording } from "../lib/fixtures/recording";

const REST = "https://api.bybit.com";
const WS = "wss://stream.bybit.com/v5/public/linear";
const SYMBOL = (process.argv[2] ?? "BTCUSDT").toUpperCase();
const SECONDS = Number(process.argv[3] ?? 60);
const OUT = join(import.meta.dirname, "..", "fixtures", "bybit", `book-${SYMBOL}.jsonl`);
const TOPIC = `orderbook.full.${SYMBOL}`;
const PARAMS = { category: "linear", symbol: SYMBOL };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function snapshot(recorder: Recorder, label: string): Promise<void> {
  const url = new URL("/v5/market/full_orderbook", REST);
  for (const [k, v] of Object.entries(PARAMS)) url.searchParams.set(k, v);
  const res = await fetch(url, { cache: "no-store" });
  const body = (await res.json()) as { retCode: number; retMsg?: string; result?: { u: number; seq: number; b: unknown[]; a: unknown[] } };
  if (res.status !== 200 || body.retCode !== 0 || !body.result) {
    throw new Error(`snapshot ${label}: HTTP ${res.status}, retCode ${body.retCode} ${body.retMsg ?? ""}`);
  }
  recorder.rest("/v5/market/full_orderbook", PARAMS, res.status, body);
  console.log(`snapshot ${label}: u=${body.result.u} seq=${body.result.seq} bids=${body.result.b.length} asks=${body.result.a.length}`);
}

async function main() {
  const recorder = new Recorder();
  let deltas = 0;
  let lastU = 0;
  const ws = new WebSocket(WS);
  const subscribed = new Promise<void>((resolve, reject) => {
    ws.onerror = () => reject(new Error("Bybit WebSocket failed"));
    ws.onmessage = (ev) => {
      const frame = JSON.parse(String(ev.data)) as { op?: string; success?: boolean; ret_msg?: string; topic?: string; data?: { u: number } };
      if (frame.op === "subscribe") {
        if (frame.success) resolve();
        else reject(new Error(`subscribe refused: ${frame.ret_msg}`));
        return;
      }
      if (frame.topic !== TOPIC) return;
      recorder.ws(TOPIC, frame);
      deltas++;
      if (lastU && frame.data && frame.data.u !== lastU + 1) console.warn(`u jumped ${lastU} -> ${frame.data.u}`);
      lastU = frame.data?.u ?? lastU;
    };
  });
  ws.onopen = () => ws.send(JSON.stringify({ op: "subscribe", args: [TOPIC] }));
  const ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ op: "ping" })), 15_000);
  await subscribed;
  console.log(`subscribed ${TOPIC}`);
  await sleep(2000);
  await snapshot(recorder, "A");
  await sleep(SECONDS * 1000);
  await snapshot(recorder, "B");
  await sleep(5000);
  clearInterval(ping);
  ws.close();
  mkdirSync(join(OUT, ".."), { recursive: true });
  writeFileSync(OUT, serializeRecording(recorder.finish()));
  console.log(`${deltas} deltas, last u=${lastU}; wrote ${OUT}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
