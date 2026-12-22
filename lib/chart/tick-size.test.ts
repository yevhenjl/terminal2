import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadTickSize } from "./tick-size";

const answer = (tickSize?: string) => new Response(JSON.stringify({ symbols: tickSize ? [{ symbol: "BTCUSDT", tickSize, pricePrecision: 2 }] : [], tickers: [] }));
const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock.mockReset());
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("asks again after a failure and an unknown symbol, then reports the tickSize once", async () => {
  fetchMock.mockResolvedValueOnce(new Response("{}", { status: 502 })).mockResolvedValueOnce(answer()).mockResolvedValue(answer("0.10"));
  const loaded = vi.fn();
  loadTickSize("BTCUSDT", loaded);
  await vi.advanceTimersByTimeAsync(0);
  expect(loaded).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(loaded.mock.calls).toEqual([["0.10"]]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("nothing is asked or reported after the stop", async () => {
  fetchMock.mockResolvedValueOnce(new Response("{}", { status: 502 })).mockResolvedValue(answer("0.10"));
  const loaded = vi.fn();
  const stop = loadTickSize("BTCUSDT", loaded);
  await vi.advanceTimersByTimeAsync(0);
  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  loadTickSize("BTCUSDT", loaded)(); // the symbol changed while the request was out
  await vi.advanceTimersByTimeAsync(60_000);
  expect(loaded).not.toHaveBeenCalled();
});
