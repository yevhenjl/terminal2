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
    expect((await ask("exchange=okx&symbol=BTCUSDT")).status).toBe(400);
    expect((await ask("exchange=binance&symbol=BTCUSDT&kind=full")).status).toBe(400);
    expect((await ask("exchange=bybit&symbol=btc-usdt")).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("with FIXTURES=1 serves the first recorded snapshot of fixtures/bybit/book-BTCUSDT.jsonl", async () => {
    vi.stubEnv("FIXTURES", "1");
    const res = await ask("exchange=bybit&symbol=BTCUSDT");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.u).toBe(2022869);
    expect(body.b.length).toBeGreaterThan(10_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/depth?exchange=binance", () => {
  const snapshot = { lastUpdateId: 42, E: 7, T: 6, bids: [["100.0", "1.5"]], asks: [["100.1", "2"]] };

  test("proxies the 1000-level /fapi/v1/depth (and /fapi/v1/rpiDepth for kind=rpi)", async () => {
    fetchMock.mockResolvedValue(Response.json(snapshot));
    const res = await ask("exchange=binance&symbol=BTCUSDT");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(snapshot);
    let url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/fapi/v1/depth");
    expect(Object.fromEntries(url.searchParams)).toEqual({ symbol: "BTCUSDT", limit: "1000" });
    fetchMock.mockResolvedValue(Response.json(snapshot));
    await ask("exchange=binance&symbol=BTCUSDT&kind=rpi");
    url = new URL(String(fetchMock.mock.calls[1][0]));
    expect(url.pathname).toBe("/fapi/v1/rpiDepth");
  });

  test("answers 502 when Binance refuses or answers something else", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockResolvedValue(Response.json({ code: -1121, msg: "Invalid symbol." }, { status: 400 }));
    expect((await ask("exchange=binance&symbol=FOOUSDT")).status).toBe(502);
    fetchMock.mockResolvedValue(Response.json({ nothing: true }));
    expect((await ask("exchange=binance&symbol=BTCUSDT")).status).toBe(502);
  });

  test("with FIXTURES=1 serves the first recorded snapshots of fixtures/binance/book-BTCUSDT.jsonl", async () => {
    vi.stubEnv("FIXTURES", "1");
    const depth = await (await ask("exchange=binance&symbol=BTCUSDT")).json();
    const rpi = await (await ask("exchange=binance&symbol=BTCUSDT&kind=rpi")).json();
    expect(depth.lastUpdateId).toBe(12493610573641);
    expect(rpi.lastUpdateId).toBe(12493610573855);
    expect(depth.bids).toHaveLength(1000);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
