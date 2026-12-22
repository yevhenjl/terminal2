import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { defaultSettings } from "@/lib/settings/schema";

// Binance lists contracts like 龙虾USDT. Every route its chart needs must take the name, and pass it on unchanged.
const SYMBOL = "龙虾USDT";

vi.mock("next/server", () => ({ connection: async () => {} }));
const report = vi.fn();
const history = vi.fn(() => []);
const mappingFor = vi.fn(async () => null);
vi.mock("@/lib/server/runtime", () => ({
  focusStore: () => ({ report }),
  liquidationStore: () => ({ history }),
  bybitOi: () => ({ mappingFor }),
}));

const fetchMock = vi.fn();
beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const get = (path: string, params: Record<string, string>) => new Request(`http://localhost${path}?${new URLSearchParams({ symbol: SYMBOL, ...params })}`);

test.each([
  ["/api/klines", { tf: "5m" }, () => import("./klines/route"), []],
  ["/api/oi", { tf: "5m", source: "sum" }, () => import("./oi/route"), []],
  ["/api/oi/live", {}, () => import("./oi/live/route"), { symbol: SYMBOL, openInterest: "5", time: 1 }],
  ["/api/depth", { exchange: "binance" }, () => import("./depth/route"), { lastUpdateId: 1, E: 1, T: 1, bids: [["1", "1"]], asks: [["2", "1"]] }],
  ["/api/depth", { exchange: "bybit" }, () => import("./depth/route"), { retCode: 0, retMsg: "OK", result: { s: SYMBOL, b: [["1", "1"]], a: [["2", "1"]], ts: 1, u: 1, seq: 1, cts: 1 } }],
])("%s %j asks the exchange for it", async (path, params, route, answer) => {
  fetchMock.mockResolvedValue(Response.json(answer));
  const res = await (await route()).GET(get(path, params as Record<string, string>));
  expect(res.status).toBe(200);
  expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("symbol")).toBe(SYMBOL);
});

test("/api/funding finds its interval", async () => {
  fetchMock.mockResolvedValue(Response.json([{ symbol: SYMBOL, fundingIntervalHours: 4 }]));
  const res = await (await import("./funding/route")).GET(get("/api/funding", {}));
  expect(await res.json()).toEqual({ symbol: SYMBOL, intervalHours: 4 });
});

test("/api/liquidations and /api/bybit-symbol look it up", async () => {
  expect((await (await import("./liquidations/route")).GET(get("/api/liquidations", {}))).status).toBe(200);
  expect(history).toHaveBeenCalledWith(SYMBOL);
  const bybit = await (await import("./bybit-symbol/route")).GET(get("/api/bybit-symbol", {}));
  expect(await bybit.json()).toEqual({ state: "absent" });
  expect(mappingFor).toHaveBeenCalledWith(SYMBOL);
});

test("/api/focus reports it", async () => {
  const body = JSON.stringify({ symbols: [SYMBOL], clientId: "page-1" });
  const res = await (await import("./focus/route")).POST(new Request("http://localhost/api/focus", { method: "POST", body }));
  expect(res.status).toBe(204);
  expect(report).toHaveBeenCalledWith({ symbols: [SYMBOL], clientId: "page-1" }, expect.any(Number));
});

test("the settings keep it as the last symbol and as a favorite", async () => {
  const { openDb } = await import("@/lib/db/open");
  const { SettingsStore } = await import("@/lib/settings/store");
  const { putSettings } = await import("@/lib/settings/handlers");
  const change = { lastSymbol: SYMBOL, favorites: ["BTCUSDT", SYMBOL] };
  const store = new SettingsStore(openDb(":memory:"));
  const res = await putSettings(store, new Request("http://localhost/api/settings", { method: "PUT", body: JSON.stringify(change) }));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ...defaultSettings(), ...change });
});
