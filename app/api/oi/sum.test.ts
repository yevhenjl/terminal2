import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BybitLiveOi } from "@/lib/server/bybit-oi";

const service = {
  start: vi.fn(),
  mappingFor: vi.fn<(symbol: string) => Promise<unknown>>(),
  live: vi.fn<(symbol: string) => BybitLiveOi>(),
};
vi.mock("@/lib/server/runtime", () => ({ bybitOi: () => service }));

const { GET } = await import("./route");
const { GET: GET_LIVE } = await import("./live/route");

const T = 300_000;
const t0 = Math.floor(Date.now() / T) * T - 10 * T;
const fetchMock = vi.fn();
const binanceRows = [
  { symbol: "BTCUSDT", sumOpenInterest: "100", sumOpenInterestValue: "5000000", timestamp: t0 + T },
  { symbol: "BTCUSDT", sumOpenInterest: "110", sumOpenInterestValue: "5500000", timestamp: t0 + 2 * T },
];
const bybitAnswer = (list: { openInterest: string; timestamp: string }[]) =>
  Response.json({ retCode: 0, retMsg: "OK", result: { category: "linear", symbol: "BTCUSDT", list, nextPageCursor: "" } });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  service.mappingFor.mockReset();
  service.live.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const route = (url: unknown) => new URL(String(url));

test("source=sum adds Bybit's OI of each period, asked for exactly the periods of Binance's page", async () => {
  service.mappingFor.mockResolvedValue({ bybitSymbol: "BTCUSDT", qtyMultiplier: 1 });
  fetchMock.mockImplementation(async (url: unknown) =>
    route(url).hostname.includes("bybit")
      ? bybitAnswer([{ openInterest: "10", timestamp: String(t0 + 2 * T) }, { openInterest: "20", timestamp: String(t0 + T) }])
      : Response.json(binanceRows));
  const res = await GET(new Request("http://localhost/api/oi?symbol=BTCUSDT&tf=5m&source=sum"));
  const body = await res.json();
  expect(body.bybit).toBe("ok");
  // Binance's price at each stamp (value / coins) values Bybit's coins
  expect(body.points).toEqual([
    { t: t0, oi: 120, oiUsdt: 6_000_000 },
    { t: t0 + T, oi: 120, oiUsdt: 6_000_000 },
  ]);
  const bybitUrl = route(fetchMock.mock.calls.find(([u]) => route(u).hostname.includes("bybit"))![0]);
  expect(bybitUrl.pathname).toBe("/v5/market/open-interest");
  expect(Object.fromEntries(bybitUrl.searchParams)).toMatchObject({
    category: "linear", symbol: "BTCUSDT", intervalTime: "5min", startTime: String(t0 + T), endTime: String(t0 + 2 * T),
  });
  // Binance never sees our `source`
  const binanceUrl = route(fetchMock.mock.calls.find(([u]) => !route(u).hostname.includes("bybit"))![0]);
  expect(binanceUrl.searchParams.has("source")).toBe(false);
});

test("Bybit unreachable: no sum points and bybit=unavailable, never an error", async () => {
  service.mappingFor.mockResolvedValue({ bybitSymbol: "BTCUSDT", qtyMultiplier: 1 });
  fetchMock.mockImplementation(async (url: unknown) => {
    if (route(url).hostname.includes("bybit")) throw new TypeError("fetch failed");
    return Response.json(binanceRows);
  });
  const res = await GET(new Request("http://localhost/api/oi?symbol=BTCUSDT&tf=5m&source=sum"));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ points: [], bybit: "unavailable" });
});

test("Bybit answering an error code counts as unavailable too", async () => {
  service.mappingFor.mockResolvedValue({ bybitSymbol: "BTCUSDT", qtyMultiplier: 1 });
  fetchMock.mockImplementation(async (url: unknown) =>
    route(url).hostname.includes("bybit") ? Response.json({ retCode: 10006, retMsg: "Too many visits", result: {} }) : Response.json(binanceRows));
  expect(await (await GET(new Request("http://localhost/api/oi?symbol=BTCUSDT&tf=5m&source=sum"))).json())
    .toEqual({ points: [], bybit: "unavailable" });
});

test("no mapping (Bybit down) is unavailable; a symbol not on Bybit is Binance alone", async () => {
  fetchMock.mockResolvedValue(Response.json(binanceRows));
  service.mappingFor.mockResolvedValueOnce(undefined);
  expect(await (await GET(new Request("http://localhost/api/oi?symbol=BTCUSDT&tf=5m&source=sum"))).json())
    .toEqual({ points: [], bybit: "unavailable" });

  fetchMock.mockResolvedValue(Response.json(binanceRows));
  service.mappingFor.mockResolvedValueOnce(null);
  const body = await (await GET(new Request("http://localhost/api/oi?symbol=BTCUSDT&tf=5m&source=sum"))).json();
  expect(body.bybit).toBe("absent");
  expect(body.points).toHaveLength(2);
});

test("a mapping load that hangs (Bybit blackholed) answers unavailable after the short wait", async () => {
  vi.useFakeTimers();
  try {
    service.mappingFor.mockReturnValue(new Promise(() => {}));
    fetchMock.mockResolvedValue(Response.json(binanceRows));
    const pending = GET(new Request("http://localhost/api/oi?symbol=BTCUSDT&tf=5m&source=sum"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(await (await pending).json()).toEqual({ points: [], bybit: "unavailable" });
  } finally {
    vi.useRealTimers();
  }
});

test("a bad source is a 400", async () => {
  expect((await GET(new Request("http://localhost/api/oi?symbol=BTCUSDT&tf=5m&source=bybit"))).status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("/api/oi/live?source=sum adds Bybit's live OI, or says why it could not", async () => {
  fetchMock.mockImplementation(async () => Response.json({ symbol: "BTCUSDT", openInterest: "100", time: 5 }));
  service.mappingFor.mockResolvedValue({ bybitSymbol: "BTCUSDT", qtyMultiplier: 1 });
  service.live.mockReturnValueOnce({ state: "ok", oi: 40, ts: 4 });
  expect(await (await GET_LIVE(new Request("http://localhost/api/oi/live?symbol=BTCUSDT&source=sum"))).json())
    .toEqual({ oi: 140, time: 5, bybit: "ok" });

  service.live.mockReturnValueOnce({ state: "unavailable" });
  expect(await (await GET_LIVE(new Request("http://localhost/api/oi/live?symbol=BTCUSDT&source=sum"))).json())
    .toEqual({ oi: 100, time: 5, bybit: "unavailable" });

  // Binance alone: the answer of before, Bybit never consulted
  service.live.mockClear();
  expect(await (await GET_LIVE(new Request("http://localhost/api/oi/live?symbol=BTCUSDT"))).json()).toEqual({ oi: 100, time: 5 });
  expect(service.live).not.toHaveBeenCalled();
});
