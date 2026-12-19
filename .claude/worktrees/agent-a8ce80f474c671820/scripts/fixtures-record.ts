// `bun run fixtures:record [--minutes 30] [--out fixtures/recording.jsonl]`
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULTS } from "@/config/defaults";
import { recordSession } from "@/lib/fixtures/record-session";
import { serializeRecording } from "@/lib/fixtures/recording";
import { BINANCE_REST } from "@/lib/exchange/binance/endpoints";
import { BINANCE_WS } from "@/lib/exchange/binance/ws-endpoint";
import { TARGET } from "./fixtures-targets";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: String(DEFAULTS.fixtures.recordMinutes) },
    out: { type: "string", default: "fixtures/recording.jsonl" },
  },
});
const minutes = Number(values.minutes);
if (!Number.isFinite(minutes) || minutes <= 0) throw new Error(`--minutes must be positive, got ${values.minutes}`);
const out = resolve(values.out!);

// PRD App. C names BINANCE_WS; the browser reads NEXT_PUBLIC_BINANCE_WS (same default)
const wsBase = process.env.BINANCE_WS ?? BINANCE_WS;

const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`\n${signal}: stopping early, saving what was recorded…`);
    controller.abort();
  });
}

console.log(`recording ${minutes} min from ${BINANCE_REST} and ${wsBase} into ${out}`);
const started = Date.now();
const ticker = setInterval(() => {
  console.log(`  ${Math.round((Date.now() - started) / 60_000)} / ${minutes} min`);
}, 60_000);

const recording = await recordSession({
  target: TARGET, restBase: BINANCE_REST, wsBase, minutes, signal: controller.signal,
  log: (line) => console.log(line),
  fetchJson: async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    return { status: res.status, body: await res.json() };
  },
  openSocket: (url, handlers) => {
    const ws = new WebSocket(url);
    ws.onmessage = (ev) => handlers.onMessage(String(ev.data));
    ws.onclose = () => handlers.onClose();
    ws.onerror = () => console.warn(`websocket error on ${url}`);
    return { close: () => ws.close() };
  },
});
clearInterval(ticker);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, serializeRecording(recording));
console.log(`saved ${recording.rest.length} REST responses and ${recording.ws.length} WS messages (${Math.round(recording.durationMs / 1000)} s)`);
