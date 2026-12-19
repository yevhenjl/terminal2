import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OIPoint } from "@/lib/types";
import { OiFallback, type OiFallbackOptions } from "./oi-fallback";

const P = 300_000; // 5m
const quietLog = { info: vi.fn(), warn: vi.fn() };
const T0 = 1_800_000_000_000; // a 5m boundary

/** The 13 points Binance would answer at `now`: the newest is the period that closed before `now`. */
function hour(now: number, oiOf: (t: number) => number = () => 100): OIPoint[] {
  const newest = Math.floor(now / P) * P - P;
  return Array.from({ length: 13 }, (_, i) => {
    const t = newest - (12 - i) * P;
    return { t, oi: oiOf(t), oiUsdt: oiOf(t) * 10 };
  });
}

function setup(over: Partial<OiFallbackOptions> = {}) {
  let wanted: string[] = [];
  const load = vi.fn(async () => hour(Date.now()));
  const fallback = new OiFallback({
    wanted: () => wanted, absentOnBybit: (s) => s !== "BTCUSDT", load, futuresDataUsed: () => 0,
    now: () => Date.now(), log: quietLog, ...over,
  });
  return { fallback, load, want: (symbols: string[]) => { wanted = symbols; } };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0 + 20_000);
});
afterEach(() => vi.useRealTimers());

describe("OiFallback (PRD §10.3)", () => {
  test("asks only for wanted symbols without a Bybit contract, once per 5m period", async () => {
    const { fallback, load, want } = setup();
    want(["BTCUSDT", "NEWUSDT"]);
    fallback.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(load.mock.calls).toEqual([["NEWUSDT"]]);
    await vi.advanceTimersByTimeAsync(P - 22_000); // until just before the next boundary + publish delay
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(fallback.state().symbols).toEqual(["NEWUSDT"]);
    fallback.stop();
  });

  test("ΔOI over 15 and 45 minutes from the points that far apart; stale or missing points give null", async () => {
    const { fallback, want } = setup({
      load: async () => hour(Date.now(), (t) => (t >= T0 - P ? 110 : t >= T0 - 4 * P ? 105 : 100)),
    });
    want(["NEWUSDT"]);
    fallback.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(fallback.changePct("NEWUSDT", 15)).toBeCloseTo((110 / 105 - 1) * 100, 9);
    expect(fallback.changePct("NEWUSDT", 45)).toBeCloseTo(10, 9);
    expect(fallback.changePct("NEWUSDT", 75)).toBeNull(); // not in the hour
    expect(fallback.changePct("BTCUSDT", 15)).toBeNull(); // not followed
    vi.setSystemTime(T0 + 16 * 60_000); // no refresh for 15 minutes past the newest close
    expect(fallback.changePct("NEWUSDT", 15)).toBeNull();
  });

  test("a symbol that stops being wanted is forgotten", async () => {
    const { fallback, want } = setup();
    want(["NEWUSDT"]);
    fallback.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(fallback.changePct("NEWUSDT", 15)).toBe(0);
    want([]);
    fallback.tick();
    expect(fallback.changePct("NEWUSDT", 15)).toBeNull();
    expect(fallback.state().symbols).toEqual([]);
  });

  test("an answer without the new point is retried after retrySec, not every second", async () => {
    const load = vi.fn(async () => hour(Date.now() - P)); // Binance has not published the last period yet
    const { fallback, want } = setup({ load });
    want(["NEWUSDT"]);
    fallback.start();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(load).toHaveBeenCalledTimes(2);
    fallback.stop();
  });

  test("never exceeds its share of the /futures/data limit, however many Candidates", async () => {
    // 700 Candidates without Bybit, Binance never brings the new point: every symbol is due every 30 s
    const symbols = Array.from({ length: 700 }, (_, i) => `C${i}USDT`);
    const sentAt: number[] = [];
    const load = vi.fn(async () => { sentAt.push(Date.now()); return []; });
    const { fallback, want } = setup({ load, absentOnBybit: () => true });
    want(symbols);
    fallback.start();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    fallback.stop();
    expect(sentAt.length).toBeGreaterThan(1000); // it does work at full pace...
    for (let i = 0; i < sentAt.length; i++) {
      const inWindow = sentAt.filter((t) => t > sentAt[i] - 300_000 && t <= sentAt[i]).length;
      expect(inWindow).toBeLessThanOrEqual(fallback.cap5m); // ...but never above 500 in any 5 minutes
    }
    expect(fallback.cap5m).toBe(500);
  });

  test("stops while the whole IP is near the /futures/data limit (charts count too)", async () => {
    let used = 960;
    const { fallback, load, want } = setup({ futuresDataUsed: () => used });
    want(["NEWUSDT"]);
    fallback.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(load).not.toHaveBeenCalled();
    used = 900;
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledTimes(1);
    fallback.stop();
  });

  test("Focus first: the order of `wanted` is the order of the queue", async () => {
    const order: string[] = [];
    const { fallback, want } = setup({ load: async (s) => { order.push(s); return []; }, absentOnBybit: () => true });
    want(["FOCUSUSDT", "AUSDT", "BUSDT"]);
    fallback.tick();
    expect(order).toEqual(["FOCUSUSDT", "AUSDT"]); // two in flight at once
  });

  test("a failed request is logged and retried later", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("502")).mockImplementation(async () => hour(Date.now()));
    const { fallback, want } = setup({ load });
    want(["NEWUSDT"]);
    fallback.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(quietLog.warn).toHaveBeenCalled();
    expect(fallback.changePct("NEWUSDT", 15)).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fallback.changePct("NEWUSDT", 15)).toBe(0);
    fallback.stop();
  });
});
