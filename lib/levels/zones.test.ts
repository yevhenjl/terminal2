import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/types";
import {
  buildZones, countConfluences, findPivots, hasRoundNumber, mergeBands, pivotBand, roundStep, selectZones, walkZone,
  zoneAlpha, zoneBreakoutAdjustment, zoneLabel, zoneStrength, type HtfZone, type Pivot, type ZoneSeed, type ZonesModel,
} from "./zones";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);
let seq = 0;
/** A closed daily candle; the open defaults to the close of nothing in particular (the middle of the range). */
const k = (h: number, l: number, c: number, o = (h + l) / 2, i = seq++): Candle => ({
  t: T0 + i * DAY, o, h, l, c, v: 1, qv: c, takerBuyQv: 0, trades: 1, closed: true,
});
const series = (rows: [number, number, number, number?][]): Candle[] => rows.map(([h, l, c, o], i) => k(h, l, c, o, i));
const pivot = (index: number, kind: Pivot["kind"] = "high"): Pivot => ({ index, t: T0 + index * DAY, kind });
const seed = (lo: number, hi: number, ...pivots: Pivot[]): ZoneSeed => ({ lo, hi, pivots });

describe("findPivots", () => {
  it("finds a High above k candles on each side and a Low below them", () => {
    const highs = [1, 2, 3, 9, 3, 2, 1, 2, 1];
    const candles = highs.map((h, i) => k(h, h - 10 + (i === 6 ? -5 : 0), h - 1, h - 1, i));
    const p = findPivots(candles, 2);
    expect(p).toEqual([{ index: 3, t: candles[3].t, kind: "high" }, { index: 6, t: candles[6].t, kind: "low" }]);
  });

  it("takes the first of equal Highs and never the last k candles", () => {
    const candles = series([[1, 0, 1], [5, 0, 1], [5, 0, 1], [2, 0, 1], [1, 0, 1], [9, 0, 1]]);
    expect(findPivots(candles, 1).filter((p) => p.kind === "high").map((p) => p.index)).toEqual([1]);
    // index 5 has no candle after it yet
    expect(findPivots(candles, 1).some((p) => p.index === 5)).toBe(false);
  });
});

describe("pivotBand", () => {
  const width = { min: 0.3, max: 1 };
  it("runs from the top of the body to the High for a pivot high, from the Low to the bottom of the body for a low", () => {
    expect(pivotBand({ o: 100, c: 102, h: 106, l: 95 }, "high", 10, width)).toEqual({ lo: 102, hi: 106 });
    expect(pivotBand({ o: 100, c: 102, h: 106, l: 95 }, "low", 10, width)).toEqual({ lo: 95, hi: 100 });
  });

  it("widens a band narrower than 0.3·ATR evenly around its middle", () => {
    expect(pivotBand({ o: 100, c: 104, h: 105, l: 95 }, "high", 10, width)).toEqual({ lo: 103, hi: 106 });
  });

  it("cuts a band wider than 1·ATR on the wick side", () => {
    expect(pivotBand({ o: 90, c: 100, h: 125, l: 89 }, "high", 10, width)).toEqual({ lo: 100, hi: 110 });
    expect(pivotBand({ o: 110, c: 100, h: 111, l: 70 }, "low", 10, width)).toEqual({ lo: 90, hi: 100 });
  });
});

describe("mergeBands", () => {
  it("joins overlapping bands and bands whose middles are < 0.5·ATR apart; others stay apart", () => {
    const out = mergeBands([seed(100, 104, pivot(5)), seed(103, 106, pivot(2)), seed(106.5, 109, pivot(9)), seed(120, 123, pivot(1))], 10);
    expect(out.map(({ lo, hi }) => [lo, hi])).toEqual([[100, 109], [120, 123]]);
    // pivots oldest first
    expect(out[0].pivots.map((p) => p.index)).toEqual([2, 5, 9]);
  });

  it("does not merge past 1·ATR: overlapping bands whose union would be wider stay apart", () => {
    const out = mergeBands([seed(100, 107, pivot(0)), seed(106, 114, pivot(1))], 10);
    expect(out.map(({ lo, hi }) => [lo, hi])).toEqual([[100, 107], [106, 114]]);
    expect(mergeBands([seed(100, 104, pivot(0)), seed(103, 110, pivot(1))], 10)).toHaveLength(1);
  });
});

describe("walkZone (reference scenario, ATR 10, zone 100–105)", () => {
  // a resistance from the pivot at 0: a reaction, a test, a break with a flip to support, a reaction as support
  const rows: [number, number, number, number?][] = [
    [105, 95, 96, 101], // 0 pivot high, touch → l 88 at 1 is ≥ 1·ATR below 100: reaction
    [97, 88, 89],
    [92, 85, 90],
    [95, 88, 94],
    [101, 93, 99], // 4 touch → no low ≤ 90 through 9: test
    [103, 96, 98],
    [99, 94, 96],
    [98, 93, 97],
    [99, 95, 97],
    [99, 94, 96],
    [108, 97, 107], // 10 close above 105: break (the touch is a test), now support
    [112, 106, 111],
    [113, 104, 112], // 12 touch as support → high 116 at 13: reaction after the flip
    [116, 110, 115],
  ];
  const candles = series(rows);
  const zone = walkZone(seed(100, 105, pivot(0)), candles, 10)!;

  it("counts reactions, tests, the break and the role change", () => {
    expect(zone).toEqual({
      key: `high:${candles[0].t}`, lo: 100, hi: 105, role: "S", pivotTs: [candles[0].t], reactions: 2, tests: 2, roleChanged: true,
      recentReaction: true, brokenT: candles[10].t,
    } satisfies HtfZone);
  });

  it("scores S = 2·2 + 1.5 + 1 = 6.5 → 7, and one more per confluence up to 10", () => {
    expect(zoneStrength(zone, 0)).toBe(7);
    expect(zoneStrength(zone, 2)).toBe(9);
    expect(zoneStrength(zone, 4)).toBe(10);
  });

  it("drops a broken zone once a close is farther than 3·ATR from it", () => {
    expect(walkZone(seed(100, 105, pivot(0)), series([...rows, [140, 130, 136]]), 10)).toBeNull();
    expect(walkZone(seed(100, 105, pivot(0)), series([...rows, [140, 130, 134]]), 10)).not.toBeNull();
  });

  it("drops a broken zone after 30 candles without a touch", () => {
    const away = (n: number): [number, number, number][] => Array.from({ length: n }, () => [125, 115, 120]);
    // the last touch is candle 12 (13 stays above 105): candles 13…42 are the 30 without a touch
    expect(walkZone(seed(100, 105, pivot(0)), series([...rows, ...away(28)]), 10)).not.toBeNull();
    expect(walkZone(seed(100, 105, pivot(0)), series([...rows, ...away(29)]), 10)).toBeNull();
  });

  it("leaves a touch whose 5 candles have not closed yet uncounted, and an old reaction is not recent", () => {
    const quiet: [number, number, number][] = Array.from({ length: 20 }, () => [98, 92, 95]);
    const z = walkZone(seed(100, 105, pivot(0)), series([[105, 95, 96, 101], [97, 88, 89], ...quiet, [101, 96, 98], [99, 95, 97]]), 10)!;
    expect([z.reactions, z.tests, z.recentReaction, z.role, z.brokenT, z.roleChanged]).toEqual([1, 0, false, "R", null, false]);
  });

  it("a retest right after the break is a new touch in the new role", () => {
    // 10 breaks above 105 and its range reaches the band; 11 dips back into it and the price rallies ≥ 1·ATR above
    const retest: [number, number, number, number?][] = [...rows.slice(0, 11), [107, 103, 106], [117, 106, 116]];
    const z = walkZone(seed(100, 105, pivot(0)), series(retest), 10)!;
    expect([z.role, z.reactions, z.tests, z.roleChanged, z.recentReaction]).toEqual(["S", 2, 2, true, true]);
  });

  it("a candle that both reaches 1·ATR away and closes beyond the far edge is a break, not a reaction", () => {
    const z = walkZone(seed(100, 105, pivot(0, "high")), series([[106, 89, 107, 101]]), 10)!;
    expect([z.reactions, z.tests, z.role]).toEqual([0, 1, "S"]);
  });

  it("mirrors for a support: a close below flips it to resistance; a close back above flips it back", () => {
    const s0 = seed(100, 105, pivot(0, "low"));
    // pivot low touches, rallies to 116 (reaction); closes below 100 (break → R); a retest from below drops to 88 (reaction as R)
    const down: [number, number, number, number?][] = [[106, 100, 104, 104], [116, 106, 115], [112, 98, 99], [103, 97, 98], [97, 88, 90]];
    const z = walkZone(s0, series(down), 10)!;
    expect([z.role, z.reactions, z.roleChanged, z.brokenT]).toEqual(["R", 2, true, T0 + 2 * DAY]);
    const back = walkZone(s0, series([...down, [107, 92, 106]]), 10)!;
    expect([back.role, back.brokenT]).toEqual(["S", T0 + 5 * DAY]);
  });

  it("an unbroken zone never expires", () => {
    const far: [number, number, number][] = Array.from({ length: 60 }, () => [60, 50, 55]);
    expect(walkZone(seed(100, 105, pivot(0)), series([[105, 95, 96, 101], ...far]), 10)?.role).toBe("R");
  });
});

describe("zoneStrength", () => {
  it("caps reactions at 3 and takes 1 per test beyond 3", () => {
    const z = { reactions: 5, tests: 6, roleChanged: false, recentReaction: false };
    expect(zoneStrength(z, 0)).toBe(3); // 6 − 3
    expect(zoneStrength({ ...z, reactions: 0, tests: 9 }, 1)).toBe(0);
  });
});

describe("confluences", () => {
  it("round numbers are multiples of 5·10^(digits − 2)", () => {
    expect([roundStep(97_000), roundStep(180), roundStep(2.3), roundStep(0.52)]).toEqual([5000, 50, 0.5, 0.05].map((x) => expect.closeTo(x, 12)));
    expect(hasRoundNumber({ lo: 94_800, hi: 95_200 })).toBe(true);
    expect(hasRoundNumber({ lo: 96_000, hi: 99_000 })).toBe(false);
    expect(hasRoundNumber({ lo: 1.98, hi: 2.01 })).toBe(true);
  });

  it("counts each kind once: period level, naked POC, round number, Fib 1.414–1.618 overlapping the zone", () => {
    const band = { lo: 96_000, hi: 97_000 };
    expect(countConfluences(band, {})).toBe(0);
    expect(countConfluences(band, { periodLevels: [96_100, 96_900, 99_000] })).toBe(1);
    expect(countConfluences(band, { periodLevels: [96_100], nakedPoc: 96_500, fibZone: [97_500, 96_800] })).toBe(3);
    expect(countConfluences(band, { nakedPoc: 95_000, fibZone: [97_100, 98_000] })).toBe(0);
    expect(countConfluences({ lo: 94_900, hi: 95_100 }, { nakedPoc: null })).toBe(1);
  });
});

describe("selectZones", () => {
  const z = (lo: number, hi: number, reactions: number, role: HtfZone["role"] = "R"): HtfZone => ({
    key: `high:${lo}`, lo, hi, role, pivotTs: [0], reactions, tests: 0, roleChanged: false, recentReaction: false, brokenT: null,
  });
  // price 1001, ATR 10 → ±30; round numbers every 500, so only 998–1002 holds one (1000)
  const model: ZonesModel = {
    atr: 10, t: 0,
    zones: [
      z(1005, 1008, 2), z(1010, 1013, 3), z(1015, 1018, 2), z(1020, 1023, 2), z(1028, 1029, 3), z(1032, 1033, 3),
      z(991, 994, 1, "S"), z(981, 984, 2, "S"), z(960, 966, 3, "S"), z(998, 1002, 2, "S"),
    ],
  };

  it("keeps S ≥ 3 within ±3·ATR, at most 3 a side, strongest then nearest", () => {
    const shown = selectZones(model, 1001);
    // above: 1032 is past 3·ATR, 1015 and 1020 lose to the nearer 1005; below: 991 has S 2, 960 is too far
    expect(shown.map((s) => `${s.lo}:${s.strength}`)).toEqual(["1010:6", "1028:6", "1005:4", "998:5", "981:4"]);
  });

  it("adds the confluences to S", () => {
    const shown = selectZones(model, 1001, { periodLevels: [992] });
    expect(shown.find((s) => s.lo === 991)?.strength).toBe(3);
  });

  it("opacity grows from 10% at S 3 to 35% at S 10; label «1Д R S7»", () => {
    expect(zoneAlpha(3)).toBeCloseTo(0.1);
    expect(zoneAlpha(10)).toBeCloseTo(0.35);
    expect(zoneAlpha(6.5)).toBeCloseTo(0.225);
    expect(zoneLabel("1d", { role: "R", strength: 7 })).toBe("1Д R S7");
    expect(zoneLabel("4h", { role: "S", strength: 5 })).toBe("4Ч S S5");
  });
});

describe("zoneBreakoutAdjustment", () => {
  const atr15 = 2;
  const zone = (lo: number, hi: number, strength: number, role: "R" | "S" = "R") => ({ lo, hi, role, strength });

  it("+5 when a resistance at the level breaks together with it", () => {
    expect(zoneBreakoutAdjustment({ zones: [zone(99.5, 101, 4)], side: "long", level: 100, price: 101.5, atr15 })).toBe(5);
    // within 0.5·ATR15 above the level counts as the same level
    expect(zoneBreakoutAdjustment({ zones: [zone(100.9, 102, 4)], side: "long", level: 100, price: 102.2, atr15 })).toBe(5);
  });

  it("−5 when a strong zone stands right behind the level or is not cleared yet", () => {
    expect(zoneBreakoutAdjustment({ zones: [zone(101.5, 103, 6)], side: "long", level: 100, price: 100.3, atr15 })).toBe(-5);
    expect(zoneBreakoutAdjustment({ zones: [zone(99.5, 103, 7)], side: "long", level: 100, price: 100.3, atr15 })).toBe(-5);
    // a weak zone in the way, a strong zone farther than 1·ATR15: nothing
    expect(zoneBreakoutAdjustment({ zones: [zone(101.5, 103, 5), zone(102.5, 104, 9)], side: "long", level: 100, price: 100.3, atr15 })).toBe(0);
    // a support the price fell through today (its role flips only on the daily close) caps a long all the same
    expect(zoneBreakoutAdjustment({ zones: [zone(101, 102, 9, "S")], side: "long", level: 100, price: 100.3, atr15 })).toBe(-5);
  });

  it("a zone below S 3 (not drawn either) gives no bonus", () => {
    expect(zoneBreakoutAdjustment({ zones: [zone(99.5, 101, 2)], side: "long", level: 100, price: 101.5, atr15 })).toBe(0);
  });

  it("both apply together, and a zone already behind the level counts for nothing", () => {
    expect(zoneBreakoutAdjustment({ zones: [zone(99.5, 100.5, 3), zone(101.5, 103, 8)], side: "long", level: 100, price: 100.8, atr15 })).toBe(0);
    expect(zoneBreakoutAdjustment({ zones: [zone(95, 99, 9)], side: "long", level: 100, price: 100.3, atr15 })).toBe(0);
  });

  it("mirrors for a short: supports below the level", () => {
    expect(zoneBreakoutAdjustment({ zones: [zone(99, 100.5, 4, "S")], side: "short", level: 100, price: 98.5, atr15 })).toBe(5);
    expect(zoneBreakoutAdjustment({ zones: [zone(97, 98.5, 6, "S")], side: "short", level: 100, price: 99.7, atr15 })).toBe(-5);
  });
});

describe("buildZones, hand-computed", () => {
  // k = 3 (1d), 24 candles, every true range 10 (ATR exactly 10). Flat days o = c = 98, 93–103.
  // Pivot high 5 (body top 104, High 106 → 2 wide, widened to 3 around 105: 103.5–106.5), down through 6 to 7.
  // Pivot low 7 (Low 91, body bottom 96: 91–96). Pivot high 14 (104.5 / 106.5 → 104–107), down through 15.
  // The two highs overlap: one zone 103.5–107 (3.5 ≤ 1·ATR wide).
  const flat: [number, number, number, number] = [103, 93, 98, 98];
  const rows: [number, number, number, number][] = Array.from({ length: 24 }, () => flat);
  rows[5] = [106, 96, 104, 98];
  rows[6] = [104, 94, 96, 104];
  rows[7] = [101, 91, 98, 96];
  rows[14] = [106.5, 96.5, 104.5, 98];
  rows[15] = [105, 95, 97, 104.5];
  const candles = series(rows);
  const model = buildZones(candles, "1d")!;

  it("finds the pivots, merges the two highs and keeps the low apart", () => {
    expect(model.atr).toBe(10);
    expect(findPivots(candles, 3).map((p) => `${p.index}${p.kind[0]}`)).toEqual(["5h", "7l", "14h"]);
    const bands = model.zones.map((z) => [z.lo, z.hi, z.role, z.pivotTs.map((t) => (t - T0) / DAY).join(",")]);
    expect(bands).toEqual([[91, 96, "S", "7"], [103.5, 107, "R", "5,14"]]);
  });

  it("counts reactions and tests per zone, scores them and shows only S ≥ 3", () => {
    const [support, resistance] = model.zones;
    // resistance: touch 5–6 → low 91 at 7 is ≤ 93.5 (reaction); touch 14–15 → low 93 at 16 (reaction, 9 candles ago)
    expect(resistance).toMatchObject({ reactions: 2, tests: 0, roleChanged: false, recentReaction: true, brokenT: null });
    // support: touch 7–13 and 15–23, never a high ≥ 106 within 5 candles: two tests
    expect(support).toMatchObject({ reactions: 0, tests: 2, roleChanged: false, recentReaction: false, brokenT: null });
    expect([zoneStrength(support, 0), zoneStrength(resistance, 0)]).toEqual([0, 5]);
    expect(selectZones(model, 98)).toMatchObject([{ lo: 103.5, hi: 107, role: "R", strength: 5, broken: false }]);
  });
});

describe("buildZones on a reference series", () => {
  // deterministic: a slow wave (so levels get revisited) plus noise, 365 daily candles
  const candles: Candle[] = [];
  let x = 0x2f6b;
  const rnd = () => ((x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let price = 100;
  for (let i = 0; i < 365; i++) {
    const o = price;
    const c = (100 + 15 * Math.sin(i / 12)) * (1 + (rnd() - 0.5) * 0.04);
    const h = Math.max(o, c) * (1 + rnd() * 0.02);
    const l = Math.min(o, c) * (1 - rnd() * 0.02);
    candles.push({ t: T0 + i * DAY, o, h, l, c, v: 1, qv: c, takerBuyQv: 0, trades: 1, closed: true });
    price = c;
  }
  const model = buildZones(candles, "1d")!;

  it("keeps every zone between 0.3 and 1 ATR wide and built from real pivots", () => {
    const pivots = new Set(findPivots(candles, 3).map((p) => p.t));
    expect(model.zones.length).toBeGreaterThanOrEqual(3);
    for (const z of model.zones) {
      expect(z.hi - z.lo).toBeGreaterThanOrEqual(0.3 * model.atr - 1e-9);
      expect(z.hi - z.lo).toBeLessThanOrEqual(model.atr + 1e-9);
      for (const t of z.pivotTs) expect(pivots.has(t)).toBe(true);
    }
  });

  it("leaves the forming candle out", () => {
    const withForming = [...candles, { ...candles.at(-1)!, t: candles.at(-1)!.t + DAY, h: 1e6, closed: false }];
    expect(buildZones(withForming, "1d")).toEqual(model);
  });

  it("matches the reference output", () => {
    const round = (v: number) => Math.round(v * 1e6) / 1e6;
    expect({
      atr: round(model.atr),
      zones: model.zones.map((z) => ({ ...z, lo: round(z.lo), hi: round(z.hi), pivotTs: z.pivotTs.map((t) => (t - T0) / DAY), brokenT: z.brokenT === null ? null : (z.brokenT - T0) / DAY })),
      shown: selectZones(model, candles.at(-1)!.c).map((s) => ({ ...s, lo: round(s.lo), hi: round(s.hi) })),
    }).toMatchSnapshot();
  });
});
