import type { EngineEvent } from "@/lib/screener/engine";
import type { SnapshotEvent } from "@/lib/screener/events";
import { createSseResponse } from "./sse";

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

/**
 * The `/api/stream` response (PRD §3, §10.5): `snapshot` on connect, `tickers` once a second from
 * the engine, `diff` (Signal rows that changed) and `signal` (a new Signal) when there are any,
 * `rating`, `inPlay` and `waking` every few seconds, `reversal` (Reversal Setups that changed; a plan cancelled by a new extreme at once), `liquidations` (minute totals that grew) at most once a second, `hint` (the server Hints of that second), `alert` (a Price Alert fired) and `alerts` (their set changed) at once, and the heartbeat of `createSseResponse`. Every event
 * carries the engine's `ts`, exchange time corrected by the measured clock offset.
 */
export function createStreamResponse({ engine, signal }: StreamOptions): Response {
  return createSseResponse(
    signal,
    ({ send }) => engine.onEvent((event) => {
      if (event.type !== "retest" && event.type !== "wokeUp") send(event.type, event.data); // those two are for Telegram only
    }),
    ({ send }) => send("snapshot", engine.snapshot()),
  );
}
