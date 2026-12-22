import { DEFAULTS } from "@/config/defaults";
import type { EngineEvent } from "@/lib/screener/engine";
import type { SnapshotEvent } from "@/lib/screener/events";
import { onShutdown } from "./shutdown";

/** What the stream needs from the screener engine. */
export interface StreamSource {
  snapshot(): SnapshotEvent;
  onEvent(listener: (event: EngineEvent) => void): () => void;
}

export interface StreamOptions {
  engine: StreamSource;
  /** Aborted when the client disconnects. */
  signal: AbortSignal;
}

const encoder = new TextEncoder();
// Chunks a slow client may leave unread before it is disconnected
const MAX_QUEUED_EVENTS = 60;

/** One SSE frame: `event:` line plus a JSON `data:` line (PRD §10.5). */
export function sseEvent(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A comment line proxies see as traffic, EventSource ignores. */
export const SSE_PING = ": ping\n\n";

/**
 * The `/api/stream` response (PRD §3, §10.5): `snapshot` on connect, `tickers` once a second from
 * the engine, `diff` (Signal rows that changed) and `signal` (a new Signal) when there are any,
 * `rating` every few seconds, `reversal` (Reversal Setups that changed; a plan cancelled by a new extreme at once), `liquidations` (minute totals that grew) at most once a second, `hint` (the server Hints of that second), `alert` (a Price Alert fired) and `alerts` (their set changed) at once, and a `: ping` heartbeat every 15 s so proxies keep the connection open. Every event
 * carries the engine's `ts`, exchange time corrected by the measured clock offset. The stream ends when the server is
 * told to stop, or the process would wait for it for ever; EventSource then connects to the next server.
 */
export function createStreamResponse({ engine, signal }: StreamOptions): Response {
  let cleanup = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
          // A client that stopped reading would make the queue grow for ever: cut it off, EventSource
          // reconnects and starts again from a fresh `snapshot`
          if ((controller.desiredSize ?? 0) < -MAX_QUEUED_EVENTS) cleanup();
        } catch {
          cleanup(); // the stream was closed under us
        }
      };
      const unsubscribe = engine.onEvent((event) => write(sseEvent(event.type, event.data)));
      const heartbeat = setInterval(() => write(SSE_PING), DEFAULTS.stream.heartbeatSec * 1000);
      let closed = false;
      let forget = () => {};
      cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        forget();
        clearInterval(heartbeat);
        signal.removeEventListener("abort", cleanup);
        try {
          controller.close();
        } catch {
          // already closed or cancelled
        }
      };
      signal.addEventListener("abort", cleanup);
      if (signal.aborted) return cleanup();
      forget = onShutdown(cleanup);
      if (closed) return;
      write(sseEvent("snapshot", engine.snapshot()));
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no", // nginx must not buffer the stream
    },
  });
}
