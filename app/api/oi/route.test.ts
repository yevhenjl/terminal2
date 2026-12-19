import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import limit from "@/fixtures/binance/oi-limit-BTCUSDT.json";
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

// fixtures/binance/oi-limit-BTCUSDT.json: openInterestHist asked with an endTime around the 30-day limit,
// recorded live by `bun scripts/record-oi.ts limit` (status and body as Binance sent them)
describe("the 30-day limit against what Binance really answered", () => {
  type Row = { timestamp: number };
  type Case = {
    period: string; status: number; params: { endTime?: number; startTime?: number };
    rowCount?: number; firstRow?: Row | null; lastRow?: Row | null; body?: unknown;
  };
  const cases = limit.cases as Record<string, Case>;
  const recorded = Object.values(cases).filter((c) => c.params.endTime !== undefined);
  // the recording keeps the count and the first and last row of a page, not all of it
  const rowsOf = (c: Case) => (c.rowCount === undefined ? c.body : [c.firstRow, c.lastRow].filter(Boolean).slice(0, c.rowCount));

  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  test("Binance refuses an endTime older than 30 days with 400 / -1130, whatever the period", () => {
    const refused = recorded.filter((c) => c.status === 400);
    expect(refused.length).toBeGreaterThanOrEqual(4);
    for (const c of refused) expect(c.body).toEqual({ msg: "parameter 'endTime' is invalid.", code: -1130 });
  });

  test.each(recorded.filter((c) => c.status !== 200 || c.rowCount === 0).map((c) => [`${c.period} endTime ${((limit.recordedAt - c.params.endTime!) / 86_400_000).toFixed(3)} days back`, c] as const))(
    "%s: we call Binance exactly when Binance would have answered",
    async (_name, c) => {
      vi.setSystemTime(limit.recordedAt);
      fetchMock.mockResolvedValue(Response.json(rowsOf(c), { status: c.status }));
      const tf = c.period as "5m" | "15m" | "1h";
      const res = await ask(`symbol=BTCUSDT&tf=${tf}&endTime=${c.params.endTime}`);
      expect(res.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(c.status === 200 ? 1 : 0);
      expect(await res.json()).toEqual({ points: [] });
    },
  );

  test("a page that reaches past the limit comes back short: the rows up to the oldest one Binance keeps", async () => {
    const c = cases.pageReachingBeyond30d;
    vi.setSystemTime(limit.recordedAt);
    fetchMock.mockResolvedValue(Response.json([c.firstRow, c.lastRow]));
    const { points } = await (await ask(`symbol=BTCUSDT&tf=5m&endTime=${c.params.endTime}`)).json();
    expect(c.rowCount).toBeLessThan(500);
    expect(points.map((p: { t: number }) => p.t)).toEqual([c.firstRow!.timestamp - 300_000, c.lastRow!.timestamp - 300_000]);
  });

  test("an endTime that passes our check but is already past Binance's (clock skew, request time) is an empty page, not a failure", async () => {
    vi.setSystemTime(limit.recordedAt);
    const refusal = cases.endTimeJustOutside;
    fetchMock.mockResolvedValue(Response.json(refusal.body, { status: 400 }));
    const res = await ask(`symbol=BTCUSDT&tf=5m&endTime=${limit.recordedAt - 30 * 86_400_000 + 500}`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ points: [] });
  });

  test("any other Binance 400 stays a failure", async () => {
    vi.setSystemTime(limit.recordedAt);
    fetchMock.mockResolvedValue(Response.json({ code: -1121, msg: "Invalid symbol." }, { status: 400 }));
    expect((await ask(`symbol=BTCUSDT&tf=5m&endTime=${limit.recordedAt - DAY}`)).status).toBe(502);
  });
});
