import { DEFAULTS } from "@/config/defaults";
import { onShutdown } from "./shutdown";

const encoder = new TextEncoder();
// Chunks a slow client may leave unread before it is disconnected
const MAX_QUEUED_EVENTS = 60;

/** One SSE frame: `event:` line plus a JSON `data:` line (PRD §10.5). */
export function sseEvent(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A comment line proxies see as traffic, EventSource ignores. */
export const SSE_PING = ": ping\n\n";

export interface SseSink {
  send(name: string, data: unknown): void;
  /** Ends the stream from the server's side. */
  end(): void;
}

/**
 * An SSE response that lives until the client leaves, `end` is called, or the server is told to stop (or the process would
 * wait for it for ever; EventSource then connects to the next server). A `: ping` every 15 s keeps proxies from closing it.
 * `subscribe` connects the source and returns its unsubscribe function; `greet` sends what a new client gets at once.
 */
export function createSseResponse(signal: AbortSignal, subscribe: (sink: SseSink) => () => void, greet: (sink: SseSink) => void): Response {
  let cleanup = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
          // A client that stopped reading would make the queue grow for ever: cut it off, EventSource
          // reconnects and starts again from a fresh state
          if ((controller.desiredSize ?? 0) < -MAX_QUEUED_EVENTS) cleanup();
        } catch {
          cleanup(); // the stream was closed under us
        }
      };
      const sink: SseSink = { send: (name, data) => write(sseEvent(name, data)), end: () => cleanup() };
      const unsubscribe = subscribe(sink);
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
      greet(sink);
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
