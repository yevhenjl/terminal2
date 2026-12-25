import { expect, test, vi } from "vitest";
import type { MarginTier } from "@/lib/reversal/trade-check";
import { MarginTiersCache, parseMarginTiers } from "./margin-tiers";

const quiet = { info: vi.fn(), warn: vi.fn() };
const bracket = (cap: number, rate: number, lev: number) => ({ bracketSeq: 1, bracketNotionalFloor: 0, bracketNotionalCap: cap, bracketMaintenanceMarginRate: rate, maxOpenPosLeverage: lev });
const body = (...riskBrackets: object[]) => ({ code: "000000", data: { brackets: [{ symbol: "ZECUSDT", updateTime: 1, riskBrackets }] } });
const TIERS: MarginTier[] = [{ maxNotional: 20_000, rate: 0.01, maxLeverage: 75 }];

test("the table of binance.com becomes tiers, ascending by size", () => {
  expect(parseMarginTiers(body(bracket(100_000, 0.015, 50), bracket(20_000, 0.01, 75))).get("ZECUSDT")).toEqual([
    { maxNotional: 20_000, rate: 0.01, maxLeverage: 75 }, { maxNotional: 100_000, rate: 0.015, maxLeverage: 50 },
  ]);
});

test("another format is refused rather than guessed at", () => {
  // percents instead of shares, an error page, no tiers
  for (const bad of [body(bracket(20_000, 1, 75)), { code: "1", data: null }, {}, body()]) expect(() => parseMarginTiers(bad)).toThrow();
});

test("the table is asked for once in 12 hours, also by simultaneous callers", async () => {
  let now = 0;
  const load = vi.fn(async () => new Map([["ZECUSDT", TIERS]]));
  const cache = new MarginTiersCache({ load, now: () => now, log: quiet });
  expect(await Promise.all([cache.of("ZECUSDT"), cache.of("NEWUSDT")])).toEqual([TIERS, null]);
  now = 12 * 3_600_000;
  await cache.of("ZECUSDT");
  expect(load).toHaveBeenCalledTimes(1);
  now += 1;
  await cache.of("ZECUSDT");
  expect(load).toHaveBeenCalledTimes(2);
});

test("a failure is an error, and the address is left alone for a minute", async () => {
  let now = 0;
  const load = vi.fn<() => Promise<Map<string, MarginTier[]>>>().mockRejectedValueOnce(new Error("403")).mockResolvedValue(new Map([["ZECUSDT", TIERS]]));
  const cache = new MarginTiersCache({ load, now: () => now, log: quiet });
  await expect(cache.of("ZECUSDT")).rejects.toThrow("unavailable");
  now = 59_999;
  await expect(cache.of("ZECUSDT")).rejects.toThrow("unavailable");
  expect(load).toHaveBeenCalledTimes(1);
  now = 60_000;
  expect(await cache.of("ZECUSDT")).toEqual(TIERS);
});

test("old data goes on being served when a refresh fails", async () => {
  let now = 0;
  const load = vi.fn<() => Promise<Map<string, MarginTier[]>>>().mockResolvedValueOnce(new Map([["ZECUSDT", TIERS]])).mockRejectedValue(new Error("down"));
  const cache = new MarginTiersCache({ load, now: () => now, log: quiet });
  await cache.of("ZECUSDT");
  now = 13 * 3_600_000;
  expect(await cache.of("ZECUSDT")).toEqual(TIERS);
});
