import { expect, test, vi } from "vitest";
import type { OIPoint } from "@/lib/types";
import { bybitInterval, fetchBybitOiHistory, parseBybitOiPage, sumOiPoints } from "./open-interest";

const T = 300_000;

test("intervals follow the chart timeframe, 5min on the 1m chart", () => {
  expect(bybitInterval("1m")).toBe("5min");
  expect(bybitInterval("5m")).toBe("5min");
  expect(bybitInterval("15m")).toBe("15min");
  expect(bybitInterval("1h")).toBe("1h");
  expect(bybitInterval("4h")).toBe("4h");
});

test("parses a page (strings as Bybit sends them)", () => {
  expect(parseBybitOiPage({
    category: "linear", symbol: "BTCUSDT",
    list: [{ openInterest: "52000.5", timestamp: "1800000300000" }, { openInterest: "51900", timestamp: "1800000000000" }],
    nextPageCursor: "c1",
  })).toEqual({ rows: [{ ts: 1_800_000_300_000, oi: 52000.5 }, { ts: 1_800_000_000_000, oi: 51900 }], nextPageCursor: "c1" });
});

test("pages with the cursor until the start is reached", async () => {
  const start = 1_800_000_000_000;
  const fetch = vi.fn()
    .mockResolvedValueOnce({ list: [{ openInterest: "3", timestamp: String(start + 2 * T) }, { openInterest: "2", timestamp: String(start + T) }], nextPageCursor: "next" })
    .mockResolvedValueOnce({ list: [{ openInterest: "1", timestamp: String(start) }], nextPageCursor: "more" });
  const rows = await fetchBybitOiHistory("BTCUSDT", "5m", start, start + 2 * T, fetch);
  expect(rows.map((r) => r.oi)).toEqual([3, 2, 1]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0]).toEqual(["/v5/market/open-interest", {
    category: "linear", symbol: "BTCUSDT", intervalTime: "5min", startTime: String(start), endTime: String(start + 2 * T), limit: "200",
  }]);
  expect(fetch.mock.calls[1][1]).toMatchObject({ cursor: "next" });
});

test("the sum adds Bybit's OI of the same period in Binance units, valued at Binance's price", () => {
  const t0 = 1_800_000_000_000;
  // Binance points are already aligned: the candle at t closed at t + T, which is Bybit's stamp
  const binance: OIPoint[] = [
    { t: t0, oi: 100, oiUsdt: 100 * 50 },
    { t: t0 + T, oi: 110, oiUsdt: 110 * 60 },
    { t: t0 + 2 * T, oi: 120, oiUsdt: 120 * 70 }, // Bybit has nothing for this period
  ];
  const bybit = [{ ts: t0 + T, oi: 4 }, { ts: t0 + 2 * T, oi: 5 }, { ts: t0 + 9 * T, oi: 99 }];
  const points = sumOiPoints(binance, bybit, { bybitSymbol: "1000BONKUSDT", qtyMultiplier: 10 }, T);
  expect(points).toEqual([
    { t: t0, oi: 140, oiUsdt: 140 * 50 },
    { t: t0 + T, oi: 160, oiUsdt: 160 * 60 },
  ]);
});
