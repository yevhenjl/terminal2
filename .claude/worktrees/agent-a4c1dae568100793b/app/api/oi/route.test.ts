import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET } from "./route";
import { GET as GET_LIVE } from "./live/route";

const DAY = 86_400_000;
const fetchMock = vi.fn();
const ask = (query: string) => GET(new Request(`http://localhost/api/oi?${query}`));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const upstream = (rows: unknown) => Response.json(rows);
const calledUrl = () => new URL(String(fetchMock.mock.calls[0][0]));

test("proxies openInterestHist with the period of the chart timeframe and aligns the points to candles", async () => {
  fetchMock.mockResolvedValue(
    upstream([{ symbol: "BTCUSDT", sumOpenInterest: "10.5", sumOpenInterestValue: "1000", timestamp: 1_800_000_300_000 }]),
  );
  const res = await ask("symbol=BTCUSDT&tf=15m&limit=200");
  expect(res.status).toBe(200);
  const url = calledUrl();
  expect(url.pathname).toBe("/futures/data/openInterestHist");
  expect(Object.fromEntries(url.searchParams)).toEqual({ symbol: "BTCUSDT", period: "15m", limit: "200" });
  // 1_800_000_300_000 is 5 min after a 15m boundary → belongs to the candle that opened 15 min before that boundary
  const { points } = await res.json();
  const boundary = Math.floor(1_800_000_300_000 / 900_000) * 900_000;
  expect(points).toEqual([{ t: boundary - 900_000, oi: 10.5, oiUsdt: 1000 }]);
});

test("1m asks for the 5m series", async () => {
  fetchMock.mockResolvedValue(upstream([]));
  await ask("symbol=BTCUSDT&tf=1m");
  expect(calledUrl().searchParams.get("period")).toBe("5m");
  expect(calledUrl().searchParams.get("limit")).toBe("500");
});

test("passes endTime on for scroll-left paging", async () => {
  fetchMock.mockResolvedValue(upstream([]));
  const endTime = Date.now() - 2 * DAY;
  await ask(`symbol=BTCUSDT&tf=5m&endTime=${endTime}`);
  expect(calledUrl().searchParams.get("endTime")).toBe(String(endTime));
});

test("history older than 30 days is empty without asking Binance", async () => {
  const res = await ask(`symbol=BTCUSDT&tf=5m&endTime=${Date.now() - 31 * DAY}`);
  expect(await res.json()).toEqual({ points: [] });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("rejects a bad query with 400 and never calls Binance", async () => {
  const res = await ask("symbol=btc&tf=5m");
  expect(res.status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("an unexpected Binance shape is a 502", async () => {
  fetchMock.mockResolvedValue(upstream({ code: -1 }));
  expect((await ask("symbol=BTCUSDT&tf=5m")).status).toBe(502);
});

test("/api/oi/live returns the current open interest in coins", async () => {
  fetchMock.mockResolvedValue(upstream({ symbol: "BTCUSDT", openInterest: "113140.310", time: 1797495943799 }));
  const res = await GET_LIVE(new Request("http://localhost/api/oi/live?symbol=BTCUSDT"));
  expect(await res.json()).toEqual({ oi: 113140.31, time: 1797495943799 });
  expect(calledUrl().pathname).toBe("/fapi/v1/openInterest");
});

test("/api/oi/live rejects a missing symbol", async () => {
  expect((await GET_LIVE(new Request("http://localhost/api/oi/live"))).status).toBe(400);
});
