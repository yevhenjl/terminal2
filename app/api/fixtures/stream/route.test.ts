import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Recorder, serializeRecording } from "@/lib/fixtures/recording";
import { GET } from "./route";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stream-route-"));
  const file = join(dir, "recording.jsonl");
  const recorder = new Recorder(() => 0);
  recorder.ws("btcusdt@kline_5m", { n: 1 });
  writeFileSync(file, serializeRecording(recorder.finish()));
  vi.stubEnv("FIXTURES_FILE", file);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const get = (query: string) => GET(new Request(`http://localhost/api/fixtures/stream${query}`));

describe("GET /api/fixtures/stream", () => {
  it("is off unless FIXTURES=1, so it never exists in a real deployment", async () => {
    expect((await get("?stream=btcusdt@kline_5m")).status).toBe(404);
  });

  describe("with FIXTURES=1", () => {
    beforeEach(() => vi.stubEnv("FIXTURES", "1"));

    it("requires a stream", async () => {
      expect((await get("")).status).toBe(400);
    });

    it("keeps a stream that was not recorded open and silent, and says so", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = await get("?stream=ethusdt@kline_5m");
      expect(res.status).toBe(200);
      expect(res.headers.get("x-fixture-stream")).toBe("missing");
      await res.body!.cancel();
    });

    it("streams the recorded messages as server-sent events", async () => {
      const res = await get("?stream=btcusdt@kline_5m&speed=20");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/event-stream");
      const reader = res.body!.getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toBe('data: {"n":1}\n\n');
      await reader.cancel();
    });

    it("finds a Bybit book stream in the book recordings (fixtures/bybit/book-*.jsonl)", async () => {
      const book = new Recorder(() => 0);
      book.ws("orderbook.full.BTCUSDT", { u: 5 });
      writeFileSync(join(dir, "book-BTCUSDT.jsonl"), serializeRecording(book.finish()));
      vi.stubEnv("FIXTURES_BOOK_DIR", dir);
      const res = await get("?stream=orderbook.full.BTCUSDT&speed=20");
      expect(res.headers.get("x-fixture-stream")).toBeNull();
      const reader = res.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: {"u":5}\n\n');
      await reader.cancel();
    });
  });
});
