import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET } from "./route";

const fetchMock = vi.fn();
const ask = (query: string) => GET(new Request(`http://localhost/api/depth?${query}`));
const result = { s: "BTCUSDT", b: [["100", "1"]], a: [["101", "2"]], ts: 5, u: 7, seq: 9, cts: 4 };

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("GET /api/depth?exchange=bybit", () => {
  test("proxies /v5/market/full_orderbook of the Bybit contract and answers { u, seq, ts, b, a }", async () => {
    fetchMock.mockResolvedValue(Response.json({ retCode: 0, retMsg: "OK", result }));
    const res = await ask("exchange=bybit&symbol=BTCUSDT");
    expect(res.status).toBe(200);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/v5/market/full_orderbook");
    expect(Object.fromEntries(url.searchParams)).toEqual({ category: "linear", symbol: "BTCUSDT" });
    expect(await res.json()).toEqual({ u: 7, seq: 9, ts: 5, b: [["100", "1"]], a: [["101", "2"]] });
  });

  test("answers 502 when Bybit refuses or is unreachable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockResolvedValue(Response.json({ retCode: 10001, retMsg: "params error", result: {} }));
    expect((await ask("exchange=bybit&symbol=BTCUSDT")).status).toBe(502);
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    expect((await ask("exchange=bybit&symbol=BTCUSDT")).status).toBe(502);
    fetchMock.mockResolvedValue(new Response("blocked", { status: 403 }));
    expect((await ask("exchange=bybit&symbol=BTCUSDT")).status).toBe(502);
  });

  test("validates the query", async () => {
    expect((await ask("symbol=BTCUSDT")).status).toBe(400);
    expect((await ask("exchange=binance&symbol=BTCUSDT")).status).toBe(400);
    expect((await ask("exchange=bybit&symbol=btc-usdt")).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("with FIXTURES=1 serves the first recorded snapshot of fixtures/bybit/book-BTCUSDT.jsonl", async () => {
    vi.stubEnv("FIXTURES", "1");
    const res = await ask("exchange=bybit&symbol=BTCUSDT");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.u).toBe(1986886);
    expect(body.b.length).toBeGreaterThan(10_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
