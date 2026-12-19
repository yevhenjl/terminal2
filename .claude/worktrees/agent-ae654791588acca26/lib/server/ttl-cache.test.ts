import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TtlCache } from "./ttl-cache";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("serves the cached value until the ttl passes", async () => {
  const load = vi.fn(async () => ({ ok: true as const, value: Math.random() }));
  const cache = new TtlCache(1000);
  const first = await cache.get(load);
  vi.advanceTimersByTime(999);
  expect(await cache.get(load)).toEqual(first);
  expect(load).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2);
  await cache.get(load);
  expect(load).toHaveBeenCalledTimes(2);
});

test("concurrent callers share one load", async () => {
  const load = vi.fn(async () => ({ ok: true as const, value: 1 }));
  const cache = new TtlCache(1000);
  await Promise.all([cache.get(load), cache.get(load), cache.get(load)]);
  expect(load).toHaveBeenCalledTimes(1);
});

test("a failed load is returned but not cached", async () => {
  const load = vi
    .fn<() => Promise<{ ok: true; value: number } | { ok: false; error: string }>>()
    .mockResolvedValueOnce({ ok: false, error: "boom" })
    .mockResolvedValueOnce({ ok: true, value: 7 });
  const cache = new TtlCache<number, string>(1000);
  expect(await cache.get(load)).toEqual({ ok: false, error: "boom" });
  expect(await cache.get(load)).toEqual({ ok: true, value: 7 });
});
