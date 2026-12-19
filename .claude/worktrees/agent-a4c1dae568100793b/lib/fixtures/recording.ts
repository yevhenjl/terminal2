import { z } from "zod";

/**
 * A fixture recording (PRD §0 step 3, T05): the REST responses and raw WebSocket messages
 * seen during one `fixtures:record` run. Messages carry the offset `t` (ms) from the start, so
 * the player can replay them at any speed. Stored as one JSON object per line (header first).
 */
export interface RestEntry {
  type: "rest";
  /** Offset from the start of the recording, ms. */
  t: number;
  /** Epoch ms the response was received: the "now" the REST consumer saw (candle `closed` flags). */
  at: number;
  path: string;
  params: Record<string, string>;
  status: number;
  body: unknown;
}

export interface WsEntry {
  type: "ws";
  t: number;
  /** Stream name without the route, e.g. `btcusdt@kline_5m`. */
  stream: string;
  /** The message exactly as the exchange sent it, parsed from JSON. */
  data: unknown;
}

export interface Recording {
  /** Epoch ms of the start. */
  startedAt: number;
  durationMs: number;
  rest: RestEntry[];
  ws: WsEntry[];
}

const FORMAT_VERSION = 1;

const header = z.object({
  type: z.literal("recording"), version: z.literal(FORMAT_VERSION),
  startedAt: z.number(), durationMs: z.number(),
});
const restEntry = z.object({
  type: z.literal("rest"), t: z.number(), at: z.number(), path: z.string(),
  params: z.record(z.string(), z.string()), status: z.number(), body: z.unknown(),
});
const wsEntry = z.object({
  type: z.literal("ws"), t: z.number(), stream: z.string(), data: z.unknown(),
});
const line = z.discriminatedUnion("type", [restEntry, wsEntry]);

/** Collects REST responses and WS messages as they happen; `now` is injected for tests. */
export class Recorder {
  private readonly startedAt: number;
  private readonly restEntries: RestEntry[] = [];
  private readonly wsEntries: WsEntry[] = [];

  constructor(private readonly now: () => number = Date.now) {
    this.startedAt = now();
  }

  rest(path: string, params: Record<string, string>, status: number, body: unknown): void {
    const at = this.now();
    this.restEntries.push({ type: "rest", t: at - this.startedAt, at, path, params, status, body });
  }

  ws(stream: string, data: unknown): void {
    this.wsEntries.push({ type: "ws", t: this.now() - this.startedAt, stream, data });
  }

  finish(): Recording {
    return {
      startedAt: this.startedAt, durationMs: this.now() - this.startedAt,
      rest: this.restEntries, ws: this.wsEntries,
    };
  }
}

export function serializeRecording(recording: Recording): string {
  const head = { type: "recording", version: FORMAT_VERSION,
    startedAt: recording.startedAt, durationMs: recording.durationMs };
  const lines = [head, ...recording.rest, ...recording.ws].map((entry) => JSON.stringify(entry));
  return lines.join("\n") + "\n";
}

export function parseRecording(text: string): Recording {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  const first = lines.shift();
  if (first === undefined) throw new Error("recording is empty: the header line is missing");
  const head = header.parse(JSON.parse(first));
  const recording: Recording = { startedAt: head.startedAt, durationMs: head.durationMs, rest: [], ws: [] };
  for (const raw of lines) {
    const entry = line.parse(JSON.parse(raw));
    if (entry.type === "rest") recording.rest.push(entry);
    else recording.ws.push(entry);
  }
  return recording;
}

/**
 * Drops messages of the named streams that follow the last kept one of the same stream by less than
 * its interval (ms): a busy stream (trades) is cut to a sample, the rest is untouched.
 */
export function thinStreams(recording: Recording, minIntervalMs: Record<string, number>): Recording {
  const lastKept = new Map<string, number>();
  const ws = recording.ws.filter((e) => {
    const interval = minIntervalMs[e.stream];
    if (interval === undefined) return true;
    const last = lastKept.get(e.stream);
    if (last !== undefined && e.t - last < interval) return false;
    lastKept.set(e.stream, e.t);
    return true;
  });
  return { ...recording, ws };
}
