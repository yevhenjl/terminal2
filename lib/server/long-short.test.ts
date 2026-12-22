import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseLongShortRatio } from "@/lib/exchange/binance/long-short";
import { RestLimiter } from "@/lib/exchange/binance/rate-limiter";
import { LongShortRatios, type LongShortRatiosOptions } from "./long-short";

const P = 300_000; // 5m
const T0 = 1_800_000_000_000; // a 5m boundary
const log = { info: vi.fn(), warn: vi.fn() };

function setup(over: Partial<LongShortRatiosOptions> = {}) {
  let wanted: string[] = [];
  const load = vi.fn(async (): Promise<{ ratio: number; ts: number } | null> => ({ ratio: 2.6, ts: Math.floor(Date.now() / P) * P }));
  const ratios = new LongShortRatios({ wanted: () => wanted, load, futuresDataUsed: () => 0, now: () => Date.now(), log, ...over });
  return { ratios, load, want: (symbols: string[]) => { wanted = symbols; } };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0 + 20_000);
  log.warn.mockClear();
});
afterEach(() => vi.useRealTimers());

test("parses the documented answer: the newest row; an empty answer is null, another shape an error", () => {
  const row = (longShortRatio: string, timestamp: number) => ({ symbol: "BTCUSDT", longShortRatio, longAccount: "0.6622", shortAccount: "0.3378", timestamp });
  expect(parseLongShortRatio([row("1.9559", 1583139900000), row("0.1960", 1583139600000)])).toEqual({ ratio: 1.9559, ts: 1583139900000 });
  expect(parseLongShortRatio([])).toBeNull();
  expect(() => parseLongShortRatio({ code: -1121 })).toThrow();
});

test("asks only for the wanted symbols, each once per 5m period", async () => {
  const { ratios, load, want } = setup();
  ratios.start();
  await vi.advanceTimersByTimeAsync(5000);
  expect(load).not.toHaveBeenCalled(); // no Focus, no Candidates: nothing is asked
  want(["AUSDT", "BUSDT", "CUSDT"]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(load.mock.calls.flat()).toEqual(["AUSDT", "BUSDT", "CUSDT"]);
  expect(ratios.ratio("AUSDT")).toBe(2.6);
  expect(ratios.ratio("ETHUSDT")).toBeNull();
  await vi.advanceTimersByTimeAsync(P - 25_000); // 5 s into the next period: its point may not be out yet
  expect(load).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(load).toHaveBeenCalledTimes(6);
  ratios.stop();
});

test("a symbol that goes in and out of the Candidates costs one request a period", async () => {
  const { ratios, load, want } = setup();
  ratios.start();
  for (let i = 0; i < 20; i++) {
    want(i % 2 === 0 ? ["AUSDT"] : []);
    await vi.advanceTimersByTimeAsync(5000);
  }
  expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(P);
  expect(ratios.state().symbols).toBe(0); // gone for a whole period: forgotten
  ratios.stop();
});

test("a failed request is tried again after 30 s; a point older than 15 minutes is no data", async () => {
  const { ratios, load, want } = setup();
  load.mockRejectedValueOnce(new Error("502"));
  want(["AUSDT"]);
  ratios.start();
  await vi.advanceTimersByTimeAsync(29_000);
  expect(load).toHaveBeenCalledTimes(1);
  expect(log.warn).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(3000);
  expect(ratios.ratio("AUSDT")).toBe(2.6);
  load.mockImplementation(async () => ({ ratio: 3, ts: T0 }));
  await vi.advanceTimersByTimeAsync(14 * 60_000);
  expect(ratios.ratio("AUSDT")).toBe(3);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ratios.ratio("AUSDT")).toBeNull();
  ratios.stop();
});

test("switched off (FIXTURES=1) it asks nothing", async () => {
  const { ratios, load, want } = setup({ enabled: false });
  want(["AUSDT"]);
  ratios.start();
  await vi.advanceTimersByTimeAsync(5000);
  expect(load).not.toHaveBeenCalled();
});

test("stays within its 200 requests per 5 minutes, however many Candidates", async () => {
  const limiter = new RestLimiter();
  const sentAt: number[] = [];
  const symbols = Array.from({ length: 700 }, (_, i) => `C${i}USDT`);
  const { ratios, want } = setup({
    load: async () => { await limiter.acquire(0, "futuresData"); sentAt.push(Date.now()); return null; },
    futuresDataUsed: () => limiter.state().futuresData.used,
  });
  want(symbols);
  ratios.start();
  await vi.advanceTimersByTimeAsync(15 * 60_000);
  ratios.stop();
  expect(sentAt.length).toBeGreaterThan(400);
  for (const at of sentAt) expect(sentAt.filter((t) => t > at - P && t <= at).length).toBeLessThanOrEqual(200);
  expect(ratios.state().cap5m).toBe(200);
});

test("stops while the whole IP is near the /futures/data limit", async () => {
  let used = 950;
  const { ratios, load, want } = setup({ futuresDataUsed: () => used });
  want(["AUSDT"]);
  ratios.start();
  await vi.advanceTimersByTimeAsync(5000);
  expect(load).not.toHaveBeenCalled();
  used = 949;
  await vi.advanceTimersByTimeAsync(1000);
  expect(load).toHaveBeenCalledTimes(1);
  ratios.stop();
});

test("with more symbols than requests every one gets its turn", async () => {
  const { ratios, load, want } = setup();
  const symbols = Array.from({ length: 260 }, (_, i) => `C${i}USDT`);
  want(symbols);
  ratios.start();
  await vi.advanceTimersByTimeAsync(2 * P);
  expect(new Set(load.mock.calls.flat()).size).toBe(260);
  ratios.stop();
});
