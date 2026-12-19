import { describe, expect, it } from "vitest";
import type { Recording } from "./recording";
import { replayRest } from "./rest-replay";

const row = (t: number) => [t, "1", "2", "0.5", "1.5", "10", t + 299_999, "15", 5, "4", "6", "0"];

const recording: Recording = {
  startedAt: 1000, durationMs: 10, ws: [],
  rest: [
    { type: "rest", t: 0, at: 1000, path: "/fapi/v1/exchangeInfo", params: {}, status: 200, body: { symbols: ["x"] } },
    { type: "rest", t: 1, at: 1001, path: "/fapi/v1/klines",
      params: { symbol: "BTCUSDT", interval: "5m", limit: "4" },
      status: 200, body: [row(0), row(300_000), row(600_000), row(900_000)] },
  ],
};

describe("replayRest", () => {
  it("returns the recorded response for a recorded request", () => {
    expect(replayRest(recording, "/fapi/v1/exchangeInfo", {})).toEqual({
      status: 200, at: 1000, body: { symbols: ["x"] },
    });
  });

  it("matches klines by symbol and interval and serves the newest `limit` rows", () => {
    const hit = replayRest(recording, "/fapi/v1/klines", { symbol: "BTCUSDT", interval: "5m", limit: "2" });
    expect(hit?.at).toBe(1001);
    expect(hit?.body).toEqual([row(600_000), row(900_000)]);
  });

  it("serves klines ending at endTime for history paging", () => {
    const hit = replayRest(recording, "/fapi/v1/klines",
      { symbol: "BTCUSDT", interval: "5m", limit: "2", endTime: "600000" });
    expect(hit?.body).toEqual([row(300_000), row(600_000)]);
  });

  it("returns null for anything that was not recorded", () => {
    expect(replayRest(recording, "/fapi/v1/klines", { symbol: "ETHUSDT", interval: "5m", limit: "2" })).toBeNull();
    expect(replayRest(recording, "/fapi/v1/openInterest", { symbol: "BTCUSDT" })).toBeNull();
  });

  it("serves openInterestHist by symbol and period, cut to `limit` and `endTime`", () => {
    const point = (timestamp: number) => ({ sumOpenInterest: "1", sumOpenInterestValue: "2", timestamp });
    const withOi: Recording = {
      ...recording,
      rest: [
        ...recording.rest,
        { type: "rest", t: 2, at: 1002, path: "/futures/data/openInterestHist",
          params: { symbol: "BTCUSDT", period: "5m", limit: "500" },
          status: 200, body: [point(300_000), point(600_000), point(900_000)] },
      ],
    };
    const params = { symbol: "BTCUSDT", period: "5m", limit: "2" };
    expect(replayRest(withOi, "/futures/data/openInterestHist", params)?.body)
      .toEqual([point(600_000), point(900_000)]);
    expect(replayRest(withOi, "/futures/data/openInterestHist", { ...params, endTime: "600000" })?.body)
      .toEqual([point(300_000), point(600_000)]);
    expect(replayRest(withOi, "/futures/data/openInterestHist", { ...params, period: "1h" })).toBeNull();
  });
});
