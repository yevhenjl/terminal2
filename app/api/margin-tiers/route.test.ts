import { afterEach, beforeEach, expect, test, vi } from "vitest";

const get = async (symbol: string) => {
  const { GET } = await import("./route");
  return GET(new Request(`http://localhost/api/margin-tiers?symbol=${encodeURIComponent(symbol)}`));
};
const TABLE = { data: { brackets: [{ symbol: "ZECUSDT", riskBrackets: [{ bracketNotionalCap: 20_000, bracketMaintenanceMarginRate: 0.01, maxOpenPosLeverage: 75 }] }] } };

beforeEach(() => vi.resetModules());
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

test("the tiers of a symbol, null for one that Binance does not list, 400 for a malformed one", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(TABLE)));
  expect(await (await get("ZECUSDT")).json()).toEqual({ symbol: "ZECUSDT", tiers: [{ maxNotional: 20_000, rate: 0.01, maxLeverage: 75 }] });
  expect(await (await get("NEWUSDT")).json()).toEqual({ symbol: "NEWUSDT", tiers: null });
  expect((await get("zecusdt")).status).toBe(400);
});

test("502 when the address refuses", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 403 })));
  expect((await get("ZECUSDT")).status).toBe(502);
});

test("with FIXTURES=1 nothing leaves the process", async () => {
  vi.stubEnv("FIXTURES", "1");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect((await get("ZECUSDT")).status).toBe(502);
  expect(fetch).not.toHaveBeenCalled();
});
