import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TARGET } from "@/scripts/fixtures-targets";
import { parseRecording } from "./recording";

// The recording that e2e and `FIXTURES=1 bun run dev` play: at least 30 min and everything the targets list
const recording = parseRecording(readFileSync("fixtures/recording.jsonl", "utf8"));

describe("fixtures/recording.jsonl", () => {
  it("covers at least 30 minutes", () => {
    expect(recording.durationMs).toBeGreaterThanOrEqual(30 * 60_000);
    expect(Math.max(...recording.ws.map((e) => e.t))).toBeGreaterThanOrEqual(29 * 60_000);
  });

  it("holds every REST request and every stream of the recorder's targets", () => {
    for (const r of TARGET.rest) {
      expect(recording.rest.some((e) => e.path === r.path && JSON.stringify(e.params) === JSON.stringify(r.params)),
        `${r.path} ${JSON.stringify(r.params)}`).toBe(true);
    }
    for (const s of TARGET.streams) {
      expect(recording.ws.some((e) => e.stream === s.name), s.name).toBe(true);
    }
  });

  it("keeps its messages in time order, which the player relies on", () => {
    const times = recording.ws.map((e) => e.t);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});
