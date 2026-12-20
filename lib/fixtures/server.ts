import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseRecording, type Recording } from "./recording";
import { replayRest, type ReplayedRest } from "./rest-replay";

/** `FIXTURES=1`: the server and the browser run from `fixtures/recording.jsonl` only (T05). */
export function fixturesEnabled(): boolean {
  return process.env.FIXTURES === "1";
}

/** The recording to play: `FIXTURES_FILE`, by default the committed `fixtures/recording.jsonl`. */
export function recordingPath(): string {
  return resolve(process.env.FIXTURES_FILE ?? "fixtures/recording.jsonl");
}

const cache = new Map<string, Recording>();

export function loadRecording(): Recording {
  const file = recordingPath();
  let recording = cache.get(file);
  if (!recording) {
    recording = parseRecording(readFileSync(file, "utf8"));
    cache.set(file, recording);
  }
  return recording;
}

/**
 * The order book recordings (`fixtures/bybit/book-*.jsonl` and `fixtures/binance/book-*.jsonl`, `bun run
 * fixtures:record-books`), kept apart from the main recording: their REST snapshots and book streams only make
 * sense together. `FIXTURES_BOOK_DIR` replaces the two folders with its own list (comma-separated).
 */
export function loadBookRecordings(): Recording[] {
  const dirs = (process.env.FIXTURES_BOOK_DIR ?? "fixtures/bybit,fixtures/binance").split(",").map((d) => resolve(d.trim()));
  const key = `books:${dirs.join(",")}`;
  let all = booksCache.get(key);
  if (!all) {
    all = dirs.flatMap((dir) => (existsSync(dir)
      ? readdirSync(dir).filter((f) => /^book-.+\.jsonl$/.test(f)).sort()
        .map((f) => parseRecording(readFileSync(resolve(dir, f), "utf8")))
      : []));
    booksCache.set(key, all);
  }
  return all;
}

const booksCache = new Map<string, Recording[]>();

/** The recording that holds `stream`: the main one first, then the book recordings; null when none does. */
export function recordingWithStream(stream: string): Recording | null {
  for (const recording of [loadRecording(), ...loadBookRecordings()]) {
    if (recording.ws.some((e) => e.stream === stream)) return recording;
  }
  return null;
}

export function fixtureRest(path: string, params: Record<string, string>): ReplayedRest | null {
  for (const recording of [loadRecording(), ...loadBookRecordings()]) {
    const hit = replayRest(recording, path, params);
    if (hit) return hit;
  }
  return null;
}
