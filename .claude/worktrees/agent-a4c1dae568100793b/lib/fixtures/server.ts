import { readFileSync } from "node:fs";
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

export function fixtureRest(path: string, params: Record<string, string>): ReplayedRest | null {
  return replayRest(loadRecording(), path, params);
}
