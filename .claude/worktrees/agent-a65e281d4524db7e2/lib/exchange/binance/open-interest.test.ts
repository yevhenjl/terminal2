import { describe, expect, test } from "vitest";
import fixture from "@/fixtures/binance/open-interest-BTCUSDT-5m.json";import {
  alignOiTimestamp, oiHistQuery, oiPeriod, parseOpenInterest, parseOiHistRows,
} from "./open-interest";

const MIN = 60_000;

describe("OI timeframe", () => {
  test("period equals the chart timeframe, except 1m which shows the 5m series (PRD §8)", () => {
    expect(oiPeriod("1m")).toBe("5m");
    expect(oiPeriod("5m")).toBe("5m");
    expect(oiPeriod("15m")).toBe("15m");
    expect(oiPeriod("1h")).toBe("1h");
  });
});

describe("end-of-period alignment (PRD §8): candleOpenTime = floor(ts / T) · T − T", () => {
  test("a point stamped at the end of a 5m period belongs to the candle that opened 5 minutes earlier", () => {
    const end = Date.UTC(2026, 11, 17, 8, 30); // 08:30:00
    expect(alignOiTimestamp(end, 5 * MIN)).toBe(Date.UTC(2026, 11, 17, 8, 25));
  });

  test("a stamp a few seconds into the next period still maps to the candle that just closed", () => {
    const end = Date.UTC(2026, 11, 17, 8, 30, 7);
    expect(alignOiTimestamp(end, 5 * MIN)).toBe(Date.UTC(2026, 11, 17, 8, 25));
  });

  test("on the 1m chart the 5m point lands on the 1m candle that closed at its stamp", () => {
    const end = Date.UTC(2026, 11, 17, 8, 30);
    expect(alignOiTimestamp(end, MIN)).toBe(Date.UTC(2026, 11, 17, 8, 29));
  });
});

describe("openInterestHist rows", () => {
  const row = (timestamp: number, oi: string, usdt: string) => ({
    symbol: "BTCUSDT", sumOpenInterest: oi, sumOpenInterestValue: usdt, CMCCirculatingSupply: "1", timestamp,
  });

  test("become OIPoints on the candle grid: coins from sumOpenInterest, USDT from sumOpenInterestValue", () => {
    const points = parseOiHistRows(
      [row(Date.UTC(2026, 11, 17, 8, 25), "113288.702", "5096511756.33"), row(Date.UTC(2026, 11, 17, 8, 30), "113269.096", "5113965157.15")],
      5 * MIN,
    );
    expect(points).toEqual([
      { t: Date.UTC(2026, 11, 17, 8, 20), oi: 113288.702, oiUsdt: 5096511756.33 },
      { t: Date.UTC(2026, 11, 17, 8, 25), oi: 113269.096, oiUsdt: 5113965157.15 },
    ]);
  });

  test("a gap in Binance's rows stays a gap: nothing is interpolated", () => {
    const points = parseOiHistRows(
      [row(5 * MIN, "1", "10"), row(20 * MIN, "2", "20")], // 10 and 15 minutes missing
      5 * MIN,
    );
    expect(points.map((p) => p.t)).toEqual([0, 15 * MIN]);
  });

  test("an unexpected shape is rejected", () => {
    expect(() => parseOiHistRows({ code: -1121 }, 5 * MIN)).toThrow();
    expect(() => parseOiHistRows([{ timestamp: 1 }], 5 * MIN)).toThrow();
  });
});

test("openInterest answer: coins and exchange time", () => {
  expect(parseOpenInterest({ symbol: "BTCUSDT", openInterest: "113140.310", time: 1797495943799 }))
    .toEqual({ oi: 113140.31, time: 1797495943799 });
  expect(() => parseOpenInterest({ symbol: "BTCUSDT" })).toThrow();
});

describe("/api/oi query", () => {
  test("defaults to a full page and coerces numbers", () => {
    expect(oiHistQuery.parse({ symbol: "BTCUSDT", tf: "5m" })).toEqual({ symbol: "BTCUSDT", tf: "5m", limit: 500 });
    expect(oiHistQuery.parse({ symbol: "BTCUSDT", tf: "1m", limit: "100", endTime: "1700000000000" }))
      .toEqual({ symbol: "BTCUSDT", tf: "1m", limit: 100, endTime: 1_700_000_000_000 });
  });
  test("limit is at most 500 (Binance's cap), symbol upper-case, timeframe one of ours", () => {
    expect(oiHistQuery.safeParse({ symbol: "BTCUSDT", tf: "5m", limit: "501" }).success).toBe(false);
    expect(oiHistQuery.safeParse({ symbol: "btcusdt", tf: "5m" }).success).toBe(false);
    expect(oiHistQuery.safeParse({ symbol: "BTCUSDT", tf: "3m" }).success).toBe(false);
  });
});

describe("alignment against the live point at a candle boundary (fixture)", () => {
  // fixtures/binance/open-interest-BTCUSDT-5m.json: openInterestHist as sent, and /fapi/v1/openInterest
  // sampled within 12 s of two 5-minute boundaries
  const FIVE = 5 * MIN;
  const points = parseOiHistRows(fixture.hist, FIVE);
  const liveNear = (boundary: number) =>
    fixture.live.filter((s) => Math.abs(s.time - boundary) <= 3_000).map((s) => Number(s.openInterest));

  test.each(fixture.boundaries)("the point stamped %i is the OI at that moment, i.e. at the close of the candle before it", (boundary) => {
    const point = points.find((p) => p.t === boundary - FIVE);
    const neighbours = [points.find((p) => p.t === boundary - 2 * FIVE), points.find((p) => p.t === boundary)];
    const samples = liveNear(boundary);
    expect(point).toBeDefined();
    expect(samples.length).toBeGreaterThan(0);
    const gap = (oi: number) => Math.min(...samples.map((s) => Math.abs(s - oi)));
    // Within 0.01% of the live value at the boundary, and far closer than the points of the next or previous candle
    expect(gap(point!.oi) / samples[0]).toBeLessThan(1e-4);
    for (const other of neighbours) if (other) expect(gap(other.oi)).toBeGreaterThan(5 * gap(point!.oi));
  });

  test("the aligned series is a gapless 5m grid that ends at the last stamped point", () => {
    points.forEach((p, i) => { if (i > 0) expect(p.t - points[i - 1].t).toBe(FIVE); });
    expect(points.at(-1)!.t).toBe(fixture.hist.at(-1)!.timestamp - FIVE);
  });
});
