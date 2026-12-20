import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { Logger } from "@/lib/log";
import { WarmupQueue, type WarmupJob } from "./warmup";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
});
afterEach(() => vi.useRealTimers());

const logs: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
const log: Logger = {
  info: (message, fields) => logs.push({ level: "info", message, fields }),
  warn: (message, fields) => logs.push({ level: "warn", message, fields }),
};

test("~500 symbols at weight 4 take about 3 minutes, never above paceFrac of the limit in any 60 s, in the given order", async () => {
  const LIMIT = 2400;
  const started: { symbol: string; at: number }[] = [];
  const queue = new WarmupQueue({ weightLimit: () => LIMIT, usedWeight1m: () => 0, log });
  const jobs: WarmupJob[] = Array.from({ length: 500 }, (_, i) => ({
    symbol: `S${i}`,
    weight: 4,
    run: async () => {
      started.push({ symbol: `S${i}`, at: Date.now() });
      await new Promise((r) => setTimeout(r, 200)); // a REST round trip
      return true;
    },
  }));
  queue.add(jobs);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(started).toHaveLength(500);
  expect(started.map((s) => s.symbol)).toEqual(jobs.map((j) => j.symbol));
  const budget = LIMIT * DEFAULTS.warmup.paceFrac;
  for (const s of started) {
    const inWindow = started.filter((o) => o.at <= s.at && o.at > s.at - 60_000).length * 4;
    expect(inWindow).toBeLessThanOrEqual(budget);
  }
  const took = started.at(-1)!.at - started[0].at;
  expect(took).toBeGreaterThan(2 * 60_000);
  expect(took).toBeLessThan(3.5 * 60_000);
  // the first minute already covers the 180 largest symbols: their Breakout can show within 60 s of a restart
  expect(started.filter((s) => s.at - started[0].at < 60_000)).toHaveLength(budget / 4);
  expect(logs.some((l) => l.message === "warm-up: done" && l.fields?.done === 500)).toBe(true);
});

test("a failed symbol is tried again later at the end of the queue; progress logs carry X-MBX-USED-WEIGHT-1M", async () => {
  logs.length = 0;
  let used = 100;
  let attempts = 0;
  const queue = new WarmupQueue({ weightLimit: () => 2400, usedWeight1m: () => used, log });
  queue.add([{ symbol: "A", weight: 4, run: async () => ++attempts > 1 }]);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts).toBe(1);
  expect(queue.has("A")).toBe(false);
  await vi.advanceTimersByTimeAsync(DEFAULTS.warmup.retrySec * 1000);
  expect(attempts).toBe(2);
  expect(logs.find((l) => l.message === "warm-up: done")?.fields).toMatchObject({ done: 1, failed: 1, usedWeight1m: 100 });

  // above half of the limit the log turns into a warning
  used = 1300;
  queue.add([{ symbol: "B", weight: 4, run: () => new Promise((r) => setTimeout(() => r(true), 30_000)) }]);
  await vi.advanceTimersByTimeAsync(DEFAULTS.warmup.logSec * 1000);
  expect(logs.some((l) => l.level === "warn" && l.fields?.usedWeight1m === 1300)).toBe(true);
  queue.stop();
});

test("retain drops waiting symbols that are no longer wanted", async () => {
  const ran: string[] = [];
  const queue = new WarmupQueue({ weightLimit: () => 40, usedWeight1m: () => 0, log }); // pace 12 a minute: 3 jobs
  queue.add(["A", "B", "C", "D", "E"].map((symbol) => ({ symbol, weight: 4, run: async () => { ran.push(symbol); return true; } })));
  queue.retain((s) => s !== "D");
  await vi.advanceTimersByTimeAsync(3 * 60_000);
  expect(ran).toEqual(["A", "B", "C", "E"]);
});

test("adding nothing new logs nothing (the Universe refresh calls add every minute)", async () => {
  logs.length = 0;
  const queue = new WarmupQueue({ weightLimit: () => 2400, usedWeight1m: () => 0, log });
  queue.add([{ symbol: "A", weight: 4, run: async () => true }]);
  await vi.advanceTimersByTimeAsync(100);
  expect(logs.filter((l) => l.message === "warm-up: done")).toHaveLength(1);
  queue.add([]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(logs.filter((l) => l.message === "warm-up: done")).toHaveLength(1);
});

test("a normal job added later goes before the waiting low jobs (a gap repair never waits behind the daily zone loads)", async () => {
  const started: string[] = [];
  const queue = new WarmupQueue({ weightLimit: () => 2400, usedWeight1m: () => 0, log });
  const job = (symbol: string, low = false): WarmupJob => ({
    symbol, weight: 300, low,
    run: async () => {
      started.push(symbol);
      return true;
    },
  });
  queue.add([job("A"), job("B@1d", true), job("C@1d", true), job("D@1d", true), job("E@1d", true)]);
  queue.add([job("F")]);
  queue.add([job("G@1d", true)]);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  // the first add already started what the concurrency allows; F jumps every low job still waiting
  const low = started.filter((s) => s.includes("@"));
  expect(low).toEqual(["B@1d", "C@1d", "D@1d", "E@1d", "G@1d"]);
  expect(started.indexOf("F")).toBeLessThan(started.indexOf("D@1d"));
  expect(started.indexOf("F")).toBeLessThanOrEqual(DEFAULTS.warmup.concurrency);
});
