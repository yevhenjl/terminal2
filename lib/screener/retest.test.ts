import { describe, expect, test, vi } from "vitest";
import { findSloping, linePrice } from "@/lib/levels/sloping";
import type { Candle, Side } from "@/lib/types";
import { LevelRetestWatch, SlopingRetestWatch, type ConfirmedBreakout } from "./retest";

const H4 = 14_400_000;
const T0 = 1_800_000_000_000 - (1_800_000_000_000 % H4);
const ts = 1_800_000_000_000;
const NO_GAP = -Infinity;

describe("the retest of a Breakout's level", () => {
  const breakout = (side: Side = "long"): ConfirmedBreakout => ({ id: "b1", symbol: "AUSDT", side, level: 100, atr: 2, confirmedAt: ts });
  /** Prices in ATR beyond the level, one a second; returns what each told. */
  function run(watch: LevelRetestWatch, away: (number | null)[], side: Side = "long", from = ts, gapEndedAt = NO_GAP) {
    return away.map((a, i) => watch.step(from + (i + 1) * 1000, gapEndedAt, () => (a === null ? null : 100 + (side === "long" ? a : -a) * 2)));
  }
  const told = (away: (number | null)[], side: Side = "long") => {
    const watch = new LevelRetestWatch();
    watch.add(breakout(side));
    return run(watch, away, side).flat();
  };

  test.each(["long", "short"] as const)("%s: leaves by 0.35 ATR, comes back within 0.15 ATR, told once", (side) => {
    expect(told([0.2, 0.4, 0.3, 0.14, 0.5, 0.1], side)).toEqual([{ kind: "level", symbol: "AUSDT", side, price: 100 }]);
  });

  test("not without leaving first", () => {
    expect(told([0.1, 0.3, 0.05, -0.1, 0.34, 0.1])).toEqual([]);
    expect(told([0.4, 0.16])).toEqual([]); // not back yet
  });

  test("dropped once the price goes more than 0.4 ATR back through the level", () => {
    expect(told([0.5, -0.41, 0.5, 0.1])).toEqual([]);
    expect(told([0.5, -0.39, 0.1])).toHaveLength(1);
  });

  test("dropped 4 hours after the confirmation", () => {
    const at = (when: number) => {
      const watch = new LevelRetestWatch();
      watch.add(breakout());
      run(watch, [0.5]);
      return watch.step(when, NO_GAP, () => 100);
    };
    expect(at(ts + 4 * 3_600_000 - 1)).toHaveLength(1);
    expect(at(ts + 4 * 3_600_000)).toEqual([]);
  });

  test("the same Breakout added again is not watched anew", () => {
    const watch = new LevelRetestWatch();
    watch.add(breakout());
    run(watch, [0.5]);
    watch.add(breakout());
    expect(run(watch, [0.1]).flat()).toHaveLength(1);
  });

  test("after a restart a price already at the level counts as told; one seen away from it is waited for", () => {
    const restored = (away: number[]) => {
      const watch = new LevelRetestWatch();
      watch.restore([breakout()]);
      return run(watch, away).flat();
    };
    expect(restored([0.1, 0.5, 0.1])).toEqual([]);
    expect(restored([0.5, 0.1])).toHaveLength(1);
    expect(restored([0.25, 0.5, 0.1])).toHaveLength(1);
  });

  test("a price found at the level after a gap of the stream is not told", () => {
    const watch = new LevelRetestWatch();
    watch.add(breakout());
    run(watch, [0.5]);
    expect(run(watch, [0.1, 0.5, 0.1], "long", ts + 60_000, ts + 30_000).flat()).toEqual([]);
  });

  test("without a price nothing is looked at", () => {
    expect(told([0.5, null, 0.1])).toHaveLength(1);
  });
});

/** 61 flat 4h candles with three highs on the line 110 − 0.1·k and a close 0.2 above it in the last one (ATR ≈ 1). */
const y = (k: number) => 110 - 0.1 * k;
function broken(bars: Record<number, Partial<Candle>> = {}, n = 61): Candle[] {
  const all: Record<number, Partial<Candle>> = { 10: { h: y(10) }, 25: { h: y(25) }, 40: { h: y(40) }, 60: { h: y(60) + 0.3, c: y(60) + 0.2 }, ...bars };
  return Array.from({ length: n }, (_, k) => ({ t: T0 + k * H4, o: 100, h: 100.5, l: 99.5, c: 100, v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed: true, ...all[k] }));
}

describe("the retest of a broken Sloping Line", () => {
  const start = T0 + 61 * H4 + 61_000; // a minute into the 4h period after the break
  const line = findSloping(broken()).broken[0];
  /** The price `away` ATR above the line at `t`. */
  const above = (away: number, t: number) => linePrice(line, t) + away * line.atr;

  function setup(load: (symbol: string) => Promise<Candle[]> = async () => broken()) {
    let now = start;
    let gapEndedAt = NO_GAP;
    const loadKlines = vi.fn(load);
    const watch = new SlopingRetestWatch({ loadKlines, now: () => now, log: { info: vi.fn(), warn: vi.fn() } });
    let coins = new Set(["AUSDT"]);
    /** One second with the price `away` ATR from the line; lets a load finish. */
    const step = async (away: number | null) => {
      const out = watch.step(now, coins, gapEndedAt, () => (away === null ? null : above(away, now)));
      await Promise.resolve();
      await Promise.resolve();
      now += 1000;
      return out;
    };
    const run = async (...aways: (number | null)[]) => {
      const out = [];
      for (const away of aways) out.push(...(await step(away)));
      return out;
    };
    return {
      run, loadKlines,
      skip: (ms: number) => { now += ms; },
      gap: () => { now += 60_000; gapEndedAt = now; },
      coins: (...next: string[]) => { coins = new Set(next); },
    };
  }

  test("left and back within 0.15 ATR: told once, with its price and touches", async () => {
    const { run, loadKlines } = setup();
    const out = await run(0.2, 0.2, 0.5, 0.14, 0.5, 0.1);
    expect(out).toEqual([{ kind: "sloping", symbol: "AUSDT", side: "long", price: expect.any(Number), touches: 3 }]);
    expect(out[0].price).toBeCloseTo(line.p1 + line.slope * (start + 3000 - line.t1), 3);
    expect(loadKlines).toHaveBeenCalledTimes(1);
    expect(loadKlines).toHaveBeenCalledWith("AUSDT", "4h", 120);
  });

  test("not without leaving, and no whole line is watched", async () => {
    const { run } = setup();
    expect(await run(0.2, 0.2, 0.3, 0.1, 0.34, 0)).toEqual([]);
    const whole = setup(async () => broken({ 60: {} }));
    expect(await whole.run(0, 0, 1, 0)).toEqual([]);
  });

  test("the candles can say it has left", async () => {
    const { run } = setup(async () => broken({ 60: { h: y(60) + 0.6, c: y(60) + 0.5 } }));
    // the first look is away from the line
    expect(await run(0.3, 0.3, 0.1)).toHaveLength(1);
  });

  test("a price already at a left line at the first look, after a start or a gap, is not told", async () => {
    const left = setup(async () => broken({ 60: { h: y(60) + 0.6, c: y(60) + 0.5 } }));
    expect(await left.run(0.1, 0.1, 0.5, 0.1)).toEqual([]);
    const gapped = setup();
    await gapped.run(0.2, 0.5);
    gapped.gap();
    expect(await gapped.run(0.1, 0.5, 0.1)).toEqual([]);
  });

  test("candles are loaded once a 4h period, a minute after it opens, and what was told stays told", async () => {
    const { run, skip, loadKlines } = setup();
    expect(await run(0.2, 0.2, 0.5, 0.1)).toHaveLength(1);
    skip(H4 - 65_000 + 30_000);
    await run(0.5);
    expect(loadKlines).toHaveBeenCalledTimes(1);
    skip(31_000);
    expect(await run(0.5, 0.5, 0.1)).toEqual([]);
    expect(loadKlines).toHaveBeenCalledTimes(2);
  });

  test.each(["high", "low"] as const)("%s edge: a line broken while the coin is watched, found with the price already back at it, is told once", async (edge) => {
    // the low edge is the same market upside down
    const flip = (candles: Candle[]) => (edge === "high" ? candles : candles.map((c) => ({ ...c, o: 200 - c.o, h: 200 - c.l, l: 200 - c.h, c: 200 - c.c })));
    let candles = flip(broken({ 60: {} })); // whole: nothing to watch yet
    const at = findSloping(flip(broken({ 60: {}, 61: { h: y(61) + 0.6, c: y(61) + 0.5 } }, 62))).broken[0];
    let now = start;
    const watch = new SlopingRetestWatch({ loadKlines: async () => candles, now: () => now, log: { info: vi.fn(), warn: vi.fn() } });
    const step = async () => {
      const out = watch.step(now, new Set(["AUSDT"]), NO_GAP, () => linePrice(at, now));
      await Promise.resolve();
      await Promise.resolve();
      now += 1000;
      return out;
    };
    expect([...(await step()), ...(await step())]).toEqual([]);
    candles = flip(broken({ 60: {}, 61: { h: y(61) + 0.6, c: y(61) + 0.5 } }, 62));
    now += H4;
    const out = [...(await step()), ...(await step()), ...(await step())];
    expect(out).toMatchObject([{ kind: "sloping", side: edge === "high" ? "long" : "short" }]);
  });

  test("a gap of the stream during the reload still counts as one", async () => {
    let candles = broken({ 60: {} });
    const { run, skip, gap } = setup(async () => candles);
    await run(0, 0);
    candles = broken({ 60: {}, 61: { h: y(61) + 0.6, c: y(61) + 0.5 } }, 62);
    skip(H4);
    gap();
    expect(await run(0.1, 0.1, 0.1)).toEqual([]);
  });

  test("what was seen left live is kept over a reload whose candles do not show it", async () => {
    const { run, skip } = setup();
    await run(0.2, 0.5);
    skip(H4);
    expect(await run(0.5, 0.1)).toHaveLength(1);
  });

  test("the forming candle is no part of the search: its close breaks nothing", async () => {
    const { run } = setup(async () => broken({ 60: {}, 61: { h: y(61) + 0.3, c: y(61) + 0.2, closed: false } }, 62));
    expect(await run(0, 0.5, 0.1)).toEqual([]);
  });

  test("the lines of a coin that left the set are forgotten", async () => {
    const { run, coins, loadKlines } = setup();
    await run(0.2, 0.5);
    coins();
    await run(0);
    coins("AUSDT");
    expect(await run(0.1, 0.1)).toEqual([]);
    expect(loadKlines).toHaveBeenCalledTimes(2);
  });

  test.each([["loaded", false], ["failed", true]])("a load that has %s makes room for the next coin", async (_, fails) => {
    const { run, coins, loadKlines } = setup(async () => {
      if (fails) throw new Error("boom");
      return broken();
    });
    coins("AUSDT", "BUSDT", "CUSDT", "DUSDT", "EUSDT", "FUSDT");
    await run(0, 0, 0);
    expect(loadKlines).toHaveBeenCalledTimes(6);
  });

  test("a failed load is tried again after the pause", async () => {
    let calls = 0;
    const { run, skip, loadKlines } = setup(async () => {
      if (++calls === 1) throw new Error("boom");
      return broken();
    });
    await run(0.2, 0.2, 0.2);
    expect(loadKlines).toHaveBeenCalledTimes(1);
    skip(300_000);
    expect(await run(0.2, 0.2, 0.5, 0.1)).toHaveLength(1);
    expect(loadKlines).toHaveBeenCalledTimes(2);
  });

  test("a few coins at a time; none, nothing is loaded", async () => {
    const { run, coins, loadKlines } = setup(() => new Promise<Candle[]>(() => {}));
    coins();
    await run(0, 0);
    expect(loadKlines).not.toHaveBeenCalled();
    coins("AUSDT", "BUSDT", "CUSDT", "DUSDT", "EUSDT", "FUSDT");
    await run(0, 0);
    expect(loadKlines).toHaveBeenCalledTimes(4);
  });
});
