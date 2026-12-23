import { describe, expect, it } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { atrWilder, type Hlc } from "@/lib/indicators/core";
import { lastSwingLeg, zigzag, zigzagWith } from "./zigzag";

const RULE = { atrMult: DEFAULTS.fib.zigzag.atrMult, atrPeriod: DEFAULTS.fib.zigzag.atrPeriod };
const LEG_RULE = { ...RULE, minLegAtr: DEFAULTS.fib.zigzag.minLegAtr };

/**
 * 200 candles along a piecewise-linear path through `turns` (index → price), candle range ±0.3 around the path, the
 * turning candles sticking out 0.5 more. `wiggles` adds a counter-move of the given size over two candles at an index
 * (below the threshold, it must not make pivots). A small deterministic jitter keeps it from being too regular.
 */
function path(turns: [number, number][], wiggles: [number, number][] = [], n = 200): Hlc[] {
  const mids: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = Math.max(0, turns.findLastIndex(([t]) => t <= i));
    const [t0, p0] = turns[s];
    const [t1, p1] = turns[s + 1] ?? [t0 + 1, p0];
    mids.push(p0 + ((p1 - p0) * (i - t0)) / (t1 - t0));
  }
  for (const [at, size] of wiggles) {
    const dir = Math.sign(mids[at + 1] - mids[at]);
    mids[at + 1] -= dir * size;
    mids[at + 2] -= dir * size * 0.5;
  }
  const turnAt = new Map(turns);
  return mids.map((m, i) => {
    const jitter = 0.05 * Math.sin(i * 1.7);
    const turn = turnAt.has(i) && i > 0 && i < n - 1;
    const peak = turn && isPeak(turns, i);
    const trough = turn && !peak;
    return { h: m + 0.3 + jitter + (peak ? 0.5 : 0), l: m - 0.3 + jitter - (trough ? 0.5 : 0), c: m + jitter };
  });
}

function isPeak(turns: [number, number][], i: number): boolean {
  const s = turns.findIndex(([t]) => t === i);
  const neighbour = turns[s + 1] ?? turns[s - 1];
  return turns[s][1] > neighbour[1];
}

// Known pivots of the fixture: a trough at 0, then alternating, legs 8–30 candles and 9–30 points long (ATR ≈ 1–2)
const TURNS: [number, number][] = [
  [0, 100], [20, 120], [45, 95], [60, 110], [90, 80], [110, 100], [135, 85], [165, 110], [185, 90], [199, 102],
];
// counter-moves of 1 point inside legs: noise, never pivots
const WIGGLES: [number, number][] = [[30, 1], [70, 1], [120, 1], [150, 1]];

describe("zigzag", () => {
  const candles = path(TURNS, WIGGLES);

  it("finds exactly the known pivots of a 200-candle fixture", () => {
    expect(candles).toHaveLength(200);
    const { pivots, pending } = zigzag(candles, RULE);
    expect(pivots.map((p) => p.index)).toEqual([0, 20, 45, 60, 90, 110, 135, 165, 185]);
    expect(pivots.map((p) => p.kind)).toEqual(pivots.map((_, i) => (i % 2 === 0 ? "low" : "high")));
    for (const p of pivots) expect(p.price).toBe(p.kind === "high" ? candles[p.index].h : candles[p.index].l);
    // the last move is still running: its extreme is pending, not a pivot
    expect(pending).toMatchObject({ kind: "high" });
  });

  it("confirms each pivot only after the move away from it is longer than 1.5·ATR", () => {
    const { pivots } = zigzag(candles, RULE);
    for (const p of pivots) expect(p.confirmedAt).toBeGreaterThan(p.index);
  });

  it("never repaints a confirmed pivot when candles are appended", () => {
    const full = zigzag(candles, RULE).pivots;
    for (let n = 15; n <= candles.length; n++) {
      const part = zigzag(candles.slice(0, n), RULE).pivots;
      expect(full.slice(0, part.length)).toEqual(part);
      // every pivot known at n was confirmed by a candle before n
      for (const p of part) expect(p.confirmedAt).toBeLessThan(n);
    }
  });

  it("finds nothing while ATR warms up or on a flat market", () => {
    expect(zigzag(candles.slice(0, 13), RULE)).toEqual({ pivots: [], pending: null });
    const flat = Array.from({ length: 100 }, (_, i) => ({ h: 100.3 + 0.1 * Math.sin(i), l: 99.7 + 0.1 * Math.sin(i), c: 100 }));
    expect(zigzag(flat, RULE).pivots).toEqual([]);
  });

  it("confirms both extremes when the first candle with ATR has left both by more than θ", () => {
    const flat = (h = 100.5, l = 99.5) => ({ h, l, c: 100 });
    const candles = Array.from({ length: 16 }, () => flat());
    candles[3] = flat(110, 99.5);
    candles[8] = flat(100.5, 90);
    candles[13] = flat(101, 99);
    candles[14] = flat(92, 91);
    candles[15] = flat(100.5, 85);
    const zz = zigzag(candles, RULE);
    expect(zz.pivots.map((p) => [p.index, p.kind, p.confirmedAt])).toEqual([[3, "high", 13], [8, "low", 13], [13, "high", 14]]);
    expect(zz.pending).toMatchObject({ index: 15, kind: "low", price: 85 });
  });

  it("keeps the earliest of equal highs as the pivot", () => {
    const up = Array.from({ length: 30 }, (_, i) => ({ h: 100 + i + 0.5, l: 100 + i - 0.5, c: 100 + i }));
    const tie = [{ h: 129.5, l: 128, c: 129 }, { h: 129.5, l: 128.5, c: 129 }, { h: 126, l: 124, c: 125 }];
    const zz = zigzag([...up, ...tie], RULE);
    expect(zz.pivots.at(-1)).toMatchObject({ index: 29, kind: "high", price: 129.5 });
  });

  it("keeps the recent pivots when older history is prepended", () => {
    const candles = path(TURNS, WIGGLES);
    const recent = zigzag(candles.slice(40), RULE).pivots.map((p) => p.index + 40);
    const full = zigzag(candles, RULE).pivots.map((p) => p.index);
    // the seeds differ, the pivots from the second leg of the shorter input on are the same
    expect(full.slice(-6)).toEqual(recent.slice(-6));
    expect(lastSwingLeg(candles.slice(40), LEG_RULE)?.b.index).toBe(lastSwingLeg(candles, LEG_RULE)!.b.index - 40);
  });

  it("does not take a reversal on the candle that makes the new extreme", () => {
    // steady rise, then one wide candle with a new High and a Low far below: the peak is confirmed by the next one
    const up = Array.from({ length: 30 }, (_, i) => ({ h: 100 + i + 0.5, l: 100 + i - 0.5, c: 100 + i }));
    const wide = { h: 135, l: 120, c: 121 };
    const after = { h: 122, l: 119, c: 120 };
    const zz = zigzag([...up, wide, after], RULE);
    expect(zz.pivots.at(-1)).toMatchObject({ index: 30, kind: "high", price: 135, confirmedAt: 31 });
  });
});

describe("lastSwingLeg", () => {
  it("is the last move between two confirmed pivots", () => {
    const candles = path(TURNS, WIGGLES);
    const leg = lastSwingLeg(candles, LEG_RULE);
    expect(leg).toMatchObject({ a: { index: 165, kind: "high" }, b: { index: 185, kind: "low" }, up: false });
    expect(leg?.a.price).toBe(candles[165].h);
    expect(leg?.b.price).toBe(candles[185].l);
  });

  it("skips a leg shorter than minLegAtr·ATR for the one before it", () => {
    const candles = path(TURNS, WIGGLES);
    const atr = atrWilder(candles, RULE.atrPeriod);
    // the last leg 165 → 185 (≈ 21.6) is shorter than the one before, 135 → 165 (≈ 26.6), in ATRs too: a minimum
    // between the two skips the last leg only
    const ratio = (a: number, b: number) => Math.abs(candles[b].l - candles[a].h) / (atr[b] ?? 1);
    const last = ratio(165, 185);
    const before = Math.abs(candles[165].h - candles[135].l) / (atr[165] ?? 1);
    expect(before).toBeGreaterThan(last);
    const leg = lastSwingLeg(candles, { ...RULE, minLegAtr: (last + before) / 2 });
    expect(leg).toMatchObject({ a: { index: 135, kind: "low" }, b: { index: 165, kind: "high" }, up: true });
    expect(lastSwingLeg(candles, { ...RULE, minLegAtr: 1000 })).toBeNull();
    // only the leg before the last one is tried: with both too short there is no leg, older ones are not searched
    const tooLong = Math.max(last, before) + 0.01;
    const { pivots } = zigzag(candles, RULE);
    const older = pivots.slice(1, -2).map((b, j) => Math.abs(b.price - pivots[j].price) / (atr[b.index] ?? 1));
    expect(Math.max(...older)).toBeGreaterThan(tooLong);
    expect(lastSwingLeg(candles, { ...RULE, minLegAtr: tooLong })).toBeNull();
  });

  it("is null without two confirmed pivots", () => {
    const candles = path(TURNS).slice(0, 20);
    expect(lastSwingLeg(candles, LEG_RULE)).toBeNull();
  });
});

it("one more candle on a known ZigZag gives what reading all of them gives", () => {
  const candles = path([[0, 100], [30, 108], [55, 101], [90, 112], [120, 104], [160, 109], [199, 97]], [[70, 1.2]]);
  let confirmed = 0;
  for (let n = 1; n <= candles.length; n++) {
    const [before, all] = [candles.slice(0, n - 1), candles.slice(0, n)];
    const known = zigzag(before, RULE);
    const full = zigzag(all, RULE);
    expect(zigzagWith(known, atrWilder(before, RULE.atrPeriod).at(-1) ?? null, all, RULE)).toEqual(full);
    if (full.pivots.length > known.pivots.length) confirmed++;
  }
  expect(confirmed).toBeGreaterThanOrEqual(5);
});
