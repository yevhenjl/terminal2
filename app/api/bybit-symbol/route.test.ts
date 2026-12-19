import { afterEach, describe, expect, test, vi } from "vitest";
import { GET } from "./route";

const mappingFor = vi.fn();
vi.mock("@/lib/server/runtime", () => ({ bybitOi: () => ({ mappingFor }) }));

const ask = (symbol: string) => GET(new Request(`http://localhost/api/bybit-symbol?symbol=${symbol}`));

afterEach(() => {
  vi.unstubAllEnvs();
  mappingFor.mockReset();
});

describe("GET /api/bybit-symbol", () => {
  test("answers the Bybit contract and its quantity multiplier", async () => {
    mappingFor.mockResolvedValue({ bybitSymbol: "SHIBUSDT", qtyMultiplier: 0.001 });
    const res = await ask("1000SHIBUSDT");
    expect(await res.json()).toEqual({ state: "ok", bybitSymbol: "SHIBUSDT", qtyMultiplier: 0.001 });
    expect(mappingFor).toHaveBeenCalledWith("1000SHIBUSDT");
  });

  test("says absent for a symbol Bybit lacks, 503 unavailable when the mapping cannot be loaded", async () => {
    mappingFor.mockResolvedValue(null);
    expect(await (await ask("XYZUSDT")).json()).toEqual({ state: "absent" });
    mappingFor.mockResolvedValue(undefined);
    const res = await ask("BTCUSDT");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ state: "unavailable" });
  });

  test("rejects a malformed symbol", async () => {
    expect((await ask("")).status).toBe(400);
    expect((await ask("btc")).status).toBe(400);
  });

  test("with FIXTURES=1 maps a symbol whose book is recorded to itself, others are absent", async () => {
    vi.stubEnv("FIXTURES", "1");
    expect(await (await ask("BTCUSDT")).json()).toEqual({ state: "ok", bybitSymbol: "BTCUSDT", qtyMultiplier: 1 });
    expect(await (await ask("ETHUSDT")).json()).toEqual({ state: "absent" });
    expect(mappingFor).not.toHaveBeenCalled();
  });
});
