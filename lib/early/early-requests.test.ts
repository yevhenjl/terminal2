// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fetchKlines } from "@/lib/chart/api-client";
import { fetchSettings } from "@/lib/settings/client";
import { defaultSettings } from "@/lib/settings/schema";
import { EARLY_REQUESTS_SCRIPT, klinesUrl } from "./early-requests";

const candle = { t: 1, o: 1, h: 1, l: 1, c: 1, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true };
// a symbol that has to be escaped in the address
const settings = { ...defaultSettings(), lastSymbol: "龙虾USDT", defaultTf: "15m" as const };
const chartUrl = klinesUrl(settings.lastSymbol, "15m", 1000);

const fetchMock = vi.fn<(url: string) => Promise<Response>>();
const urls = () => fetchMock.mock.calls.map(([url]) => url);
const runScript = () => { new Function(EARLY_REQUESTS_SCRIPT)(); };

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async (url) =>
    new Response(JSON.stringify(url === "/api/settings" ? settings : { candles: [candle] })));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(globalThis, "__earlyRequests");
});

test("the page's first settings and candles come from the script's requests, the next ones are its own", async () => {
  runScript();
  const loaded = await fetchSettings();
  expect(loaded.lastSymbol).toBe("龙虾USDT");
  // the candles were asked for before the page got the settings
  expect(urls()).toEqual(["/api/settings", chartUrl]);
  expect(await fetchKlines("龙虾USDT", "15m", 1000)).toEqual([candle]);
  expect(fetchMock).toHaveBeenCalledTimes(2);

  await fetchSettings();
  await fetchKlines("龙虾USDT", "15m", 1000);
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

test("another symbol, timeframe or page of history does not take the early candles", async () => {
  runScript();
  await fetchSettings();
  await fetchKlines("BTCUSDT", "15m", 1000);
  await fetchKlines("龙虾USDT", "15m", 500, undefined, 5);
  expect(urls().slice(2)).toEqual([klinesUrl("BTCUSDT", "15m", 1000), klinesUrl("龙虾USDT", "15m", 500, 5)]);
});

test("a script that runs after the page's own first request does nothing", async () => {
  await fetchSettings();
  runScript();
  await fetchKlines("龙虾USDT", "15m", 1000);
  expect(urls()).toEqual(["/api/settings", chartUrl]);
});

test("a failed early request is asked again by the page", async () => {
  fetchMock.mockResolvedValueOnce(new Response("{}", { status: 503 }));
  runScript();
  expect((await fetchSettings()).lastSymbol).toBe("龙虾USDT");
  expect(urls()).toEqual(["/api/settings", "/api/settings"]);
});

test("the backtest page and a link to a moment ask for the settings alone", async () => {
  for (const path of ["/backtest", "/?symbol=ETHUSDT&t=1763000000000&side=long"]) {
    window.history.replaceState(null, "", path);
    Reflect.deleteProperty(globalThis, "__earlyRequests");
    fetchMock.mockClear();
    runScript();
    await fetchSettings();
    expect(urls(), path).toEqual(["/api/settings"]);
  }
  window.history.replaceState(null, "", "/");
});

test("an answer that waited over 10 s is out of date", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  runScript();
  await fetchSettings();
  vi.setSystemTime(Date.now() + 10_001);
  await fetchKlines("龙虾USDT", "15m", 1000);
  expect(urls().filter((u) => u === chartUrl)).toHaveLength(2);
});

test("a request given up meanwhile rejects, though its early answer came", async () => {
  runScript();
  const abort = new AbortController();
  const loading = fetchSettings(abort.signal);
  abort.abort();
  await expect(loading).rejects.toThrow();
});
