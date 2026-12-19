import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Recording } from "./recording";
import { replayStream } from "./stream";

const recording: Recording = {
  startedAt: 0, durationMs: 4000, rest: [],
  ws: [
    { type: "ws", t: 0, stream: "btcusdt@kline_5m", data: { n: 1 } },
    { type: "ws", t: 500, stream: "ethusdt@kline_5m", data: { n: 2 } },
    { type: "ws", t: 1000, stream: "btcusdt@kline_5m", data: { n: 3 } },
  ],
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Collects everything the stream has pushed, as text, while the test advances the clock. */
function collect(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  const chunks: string[] = [];
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      chunks.push(decoder.decode(value));
    }
  })();
  return { chunks, cancel: () => reader.cancel() };
}

describe("replayStream", () => {
  it("emits the messages of one stream as server-sent events, in recorded time", async () => {
    const { chunks } = collect(replayStream(recording, "btcusdt@kline_5m", 1));
    await vi.advanceTimersByTimeAsync(0);
    expect(chunks).toEqual(['data: {"n":1}\n\n']);
    await vi.advanceTimersByTimeAsync(999);
    expect(chunks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(chunks).toEqual(['data: {"n":1}\n\n', 'data: {"n":3}\n\n']);
  });

  it("runs ×20 faster", async () => {
    const { chunks } = collect(replayStream(recording, "btcusdt@kline_5m", 20));
    await vi.advanceTimersByTimeAsync(49);
    expect(chunks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(chunks).toHaveLength(2);
  });

  it("stays open after the last message and stops its timers when cancelled", async () => {
    const { chunks, cancel } = collect(replayStream(recording, "btcusdt@kline_5m", 20));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(chunks).toHaveLength(2);
    await cancel();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops the replay when the client goes away mid-way", async () => {
    const { chunks, cancel } = collect(replayStream(recording, "btcusdt@kline_5m", 1));
    await vi.advanceTimersByTimeAsync(500);
    await cancel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(chunks).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
