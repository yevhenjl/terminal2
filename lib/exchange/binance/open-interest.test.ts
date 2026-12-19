import { describe, expect, test } from "vitest";
import recorded from "@/fixtures/binance/oi-alignment-BTCUSDT.json";
import {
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

// fixtures/binance/oi-alignment-BTCUSDT.json, recorded live by `bun scripts/record-oi.ts alignment`:
// /fapi/v1/openInterest once a second for 11 minutes around a 15-minute boundary, then openInterestHist
// 5m and 15m as sent. Three 5-minute boundaries lie in the window, one of them a 15-minute one.
//
// What the data can prove: the live endpoint is a cache that refreshes about every 4 s and answers 0-9 s
// after its own `time`, and BTC's OI moves about 1 coin per refresh. So a point stamped B is compared with
// the live snapshots taken within SNAPSHOT_WINDOW of B (by the exchange's `time`, not ours), never with
// one exact second, and «no shift» means: right period, not one period off. Nothing finer is claimed.
describe("alignment against live OI around real boundaries (fixture)", () => {
  const SNAPSHOT_WINDOW = 15_000;
  const snapshots = [...new Map(recorded.live.map((s) => [s.time, { time: s.time, oi: Number(s.openInterest) }])).values()];
  /** Smallest distance in coins from `oi` to a live snapshot taken within the window around `boundary`. */
  const gapAt = (boundary: number, oi: number) =>
    Math.min(...snapshots.filter((s) => Math.abs(s.time - boundary) <= SNAPSHOT_WINDOW).map((s) => Math.abs(s.oi - oi)));

  const series = [
    { name: "5m chart", rows: recorded.hist5m.rows, candleMs: 5 * MIN, stepMs: 5 * MIN, boundaries: recorded.boundaries5m },
    { name: "15m chart", rows: recorded.hist15m.rows, candleMs: 15 * MIN, stepMs: 15 * MIN, boundaries: recorded.boundaries15m },
    // the 1m chart shows the 5m series: a 5m row lands on the 1m candle that closes at its stamp
    { name: "1m chart (5m series, stepped)", rows: recorded.hist5m.rows, candleMs: MIN, stepMs: 5 * MIN, boundaries: recorded.boundaries5m },
  ];

  test("the recording covers three 5-minute boundaries, one of them a 15-minute one, with live samples on both sides", () => {
    expect(recorded.boundaries5m).toHaveLength(3);
    expect(recorded.boundaries15m).toHaveLength(1);
    expect(snapshots.length).toBeGreaterThan(100); // 187 distinct snapshots in 660 samples: the cache answers repeats
    for (const b of recorded.boundaries5m) {
      expect(snapshots.some((s) => s.time < b && b - s.time <= SNAPSHOT_WINDOW)).toBe(true);
      expect(snapshots.some((s) => s.time > b && s.time - b <= SNAPSHOT_WINDOW)).toBe(true);
    }
  });

  describe.each(series)("$name", ({ rows, candleMs, stepMs, boundaries }) => {
    const points = parseOiHistRows(rows, candleMs);

    test.each(boundaries)("the row stamped %i sits on the candle that closes then and equals the live OI at that moment", (boundary) => {
      const point = points.find((p) => p.t === boundary - candleMs);
      expect(point).toBeDefined();
      // the live value at the boundary, to a few coins out of ~115 000 (measured: at most 4.1 coins)
      expect(gapAt(boundary, point!.oi)).toBeLessThan(5);
      // and far closer to the live value than the rows of the periods around it (measured: at least 8 times)
      const gap = gapAt(boundary, point!.oi);
      const neighbours = points.filter((p) => Math.abs(p.t - point!.t) === stepMs);
      expect(neighbours.length).toBeGreaterThan(0);
      for (const other of neighbours) expect(gapAt(boundary, other.oi)).toBeGreaterThan(5 * gap);
    });

    test("the aligned series has no gaps and ends on the newest published period", () => {
      points.forEach((p, i) => { if (i > 0) expect(p.t - points[i - 1].t).toBe(stepMs); });
      expect(points.at(-1)!.t).toBe(rows.at(-1)!.timestamp - candleMs);
    });
  });

  test("at the shared 15-minute boundary the 5m and 15m rows are one snapshot", () => {
    const [boundary] = recorded.boundaries15m;
    const at = (rows: { timestamp: number; sumOpenInterest: string }[]) => rows.find((r) => r.timestamp === boundary)?.sumOpenInterest;
    expect(at(recorded.hist15m.rows)).toBeDefined();
    expect(at(recorded.hist15m.rows)).toBe(at(recorded.hist5m.rows));
  });
});
