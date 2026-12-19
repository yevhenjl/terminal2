import { expect, test, vi } from "vitest";
import { FundingInfoCache } from "./funding-info";

const HOUR = 3_600_000;
const quietLog = { info: vi.fn(), warn: vi.fn() };

test("fundingInfo is fetched once and cached for an hour (PRD §2)", async () => {
  let now = 0;
  const load = vi.fn(async () => new Map([["GTCUSDT", 4]]));
  const cache = new FundingInfoCache({ load, now: () => now });
  expect(await cache.intervalHours("GTCUSDT")).toBe(4);
  expect(await cache.intervalHours("BTCUSDT")).toBe(8); // no record: 8 h symbol
  now = HOUR - 1;
  await cache.intervalHours("GTCUSDT");
  expect(load).toHaveBeenCalledTimes(1);
  now = HOUR + 1;
  await cache.intervalHours("GTCUSDT");
  expect(load).toHaveBeenCalledTimes(2);
});

test("simultaneous callers share one request", async () => {
  const load = vi.fn(async () => new Map([["GTCUSDT", 4]]));
  const cache = new FundingInfoCache({ load });
  const all = await Promise.all([cache.intervalHours("GTCUSDT"), cache.intervalHours("GTCUSDT"), cache.intervalHours("X")]);
  expect(all).toEqual([4, 4, 8]);
  expect(load).toHaveBeenCalledTimes(1);
});

test("a failed first load is an error, not a silent 8 h default, and is retried by the next call", async () => {
  const load = vi.fn<() => Promise<Map<string, number>>>().mockRejectedValueOnce(new Error("429")).mockResolvedValue(new Map([["GTCUSDT", 4]]));
  const cache = new FundingInfoCache({ load, log: quietLog });
  await expect(cache.intervalHours("GTCUSDT")).rejects.toThrow("429");
  expect(await cache.intervalHours("GTCUSDT")).toBe(4);
});

test("when a refresh fails the stale data keeps being served", async () => {
  let now = 0;
  const load = vi.fn<() => Promise<Map<string, number>>>().mockResolvedValueOnce(new Map([["GTCUSDT", 4]])).mockRejectedValue(new Error("down"));
  const cache = new FundingInfoCache({ load, now: () => now, log: quietLog });
  await cache.intervalHours("GTCUSDT");
  now = 2 * HOUR;
  expect(await cache.intervalHours("GTCUSDT")).toBe(4);
  expect(quietLog.warn).toHaveBeenCalled();
});
