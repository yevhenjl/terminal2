import { describe, expect, it } from "vitest";
import { parseRecording, Recorder, serializeRecording, thinStreams } from "./recording";

function fakeClock(start: number) {
  let now = start;
  return { now: () => now, advance: (ms: number) => void (now += ms) };
}

describe("Recorder", () => {
  it("stamps REST responses and WS messages with their offset from the start", () => {
    const clock = fakeClock(1_000_000);
    const recorder = new Recorder(clock.now);

    recorder.rest("/fapi/v1/klines", { symbol: "BTCUSDT", interval: "5m" }, 200, [[1, "2"]]);
    clock.advance(250);
    recorder.ws("btcusdt@kline_5m", { e: "kline", E: 1 });
    clock.advance(1750);
    const recording = recorder.finish();

    expect(recording.startedAt).toBe(1_000_000);
    expect(recording.durationMs).toBe(2000);
    expect(recording.rest).toEqual([
      { type: "rest", t: 0, at: 1_000_000, path: "/fapi/v1/klines",
        params: { symbol: "BTCUSDT", interval: "5m" }, status: 200, body: [[1, "2"]] },
    ]);
    expect(recording.ws).toEqual([
      { type: "ws", t: 250, stream: "btcusdt@kline_5m", data: { e: "kline", E: 1 } },
    ]);
  });
});

describe("recording file format", () => {
  it("round-trips through the line-based text form", () => {
    const clock = fakeClock(5_000);
    const recorder = new Recorder(clock.now);
    recorder.rest("/fapi/v1/exchangeInfo", {}, 200, { symbols: [] });
    clock.advance(10);
    recorder.ws("btcusdt@kline_5m", { k: { c: "1.5" } });
    clock.advance(10);
    const recording = recorder.finish();

    const text = serializeRecording(recording);

    expect(text.endsWith("\n")).toBe(true);
    // header + one line per entry: a 30 min recording stays diffable and streamable
    expect(text.trimEnd().split("\n")).toHaveLength(3);
    expect(parseRecording(text)).toEqual(recording);
  });

  it("rejects text that is not a recording", () => {
    expect(() => parseRecording("")).toThrow(/header/);
    expect(() => parseRecording('{"type":"ws","t":0}\n')).toThrow();
  });
});

describe("thinStreams", () => {
  it("keeps a stream's first message and then one per interval, and leaves other streams alone", () => {
    const clock = fakeClock(0);
    const recorder = new Recorder(clock.now);
    for (let i = 0; i < 10; i++) {
      recorder.ws("busy", { i });
      recorder.ws("calm", { i });
      clock.advance(40);
    }
    const thinned = thinStreams(recorder.finish(), { busy: 100 });

    // busy messages at 0, 40, 80, 120, ... 360 ms: kept at 0, 120, 240, 360
    expect(thinned.ws.filter((e) => e.stream === "busy").map((e) => e.t)).toEqual([0, 120, 240, 360]);
    expect(thinned.ws.filter((e) => e.stream === "calm")).toHaveLength(10);
    expect(thinned.durationMs).toBe(400);
  });
});
