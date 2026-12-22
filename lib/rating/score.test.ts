import { describe, expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { defaultSrThresholds } from "@/lib/settings/schema";
import * as formula from "./score";
import { direction, renormalise, type RatingInputs, type RatingWeights } from "./score";

const W = DEFAULTS.rating.weights;
const T = defaultSrThresholds();
const components = (x: RatingInputs, t = T) => formula.components(x, t.natr5);
const penalties = (x: RatingInputs, t = T) => formula.penalties(x, t);
const score = (x: RatingInputs, w: RatingWeights, t = T) => formula.score(x, w, t);

// Each component lands on 0.5 or another round number, so SR can be added up by hand
const base = (over: Partial<RatingInputs> = {}): RatingInputs => ({
  side: "long", dSource: "signal",
  signal: { kind: "breakout15m", side: "long", state: "breaking", strength: 50 },
  er12: 0.42, //            eff  = (0.42 − 0.15) / 0.45 = 0.6
  costRatio: 0.3, //        cost = (0.5 − 0.3) / 0.4 = 0.5
  rvol: 2, //               act  = (2 − 1) / 2 = 0.5
  //                        setup = 0.8 (Пробой) × 50 / 100 = 0.4
  quoteVol24h: 20e6 * Math.sqrt(50), // liq = log₁₀(√50) / log₁₀ 50 = 0.5
  natr5: 0.25, //           vol  = (0.25 − 0.15) / 0.2 = 0.5
  oiChg1hPct: 2.5, cvd1h: 1000, // flow = 0.6 · 2.5/5 + 0.4 · 1 = 0.7
  rs1hPct: 1, //            ind  = 1 / 2 = 0.5
  stretchAtr: 1, funding8hPct: 0.01, fundingInMin: 120, chop: 40,
  ...over,
});

describe("Scalp Rating formula", () => {
  test("components by hand", () => {
    const c = components(base());
    expect(c.eff).toBeCloseTo(0.6, 12);
    expect(c.cost).toBeCloseTo(0.5, 12);
    expect(c.act).toBeCloseTo(0.5, 12);
    expect(c.setup).toBeCloseTo(0.4, 12);
    expect(c.liq).toBeCloseTo(0.5, 12);
    expect(c.vol).toBeCloseTo(0.5, 12);
    expect(c.flow).toBeCloseTo(0.7, 12);
    expect(c.ind).toBeCloseTo(0.5, 12);
  });

  test("SR = Σ weight × component: 20·0.6 + 15·0.5 + 15·0.5 + 15·0.4 + 10·0.5 + 10·0.5 + 10·0.7 + 5·0.5 = 52.5", () => {
    expect(score(base(), W).sr).toBeCloseTo(52.5, 9);
  });

  test("short side: CVD and RS count against d; s_setup by state; Impulse is a flat 0.5", () => {
    const c = components(base({ side: "short", cvd1h: 1000, rs1hPct: -1 }));
    expect(c.flow).toBeCloseTo(0.3, 12); // CVD up does not confirm a short
    expect(c.ind).toBeCloseTo(0.5, 12); // −1 · −1 / 2
    expect(components(base({ signal: { kind: "breakout15m", side: "long", state: "confirmed", strength: 50 } })).setup).toBe(0.5);
    expect(components(base({ signal: { kind: "breakout15m", side: "long", state: "preparing", strength: 50 } })).setup).toBeCloseTo(0.3, 12);
    expect(components(base({ signal: { kind: "impulse5m", side: "long" } })).setup).toBe(0.5);
    expect(components(base({ signal: null })).setup).toBe(0);
  });

  test("a missing component is left out and the other weights are scaled back to 100", () => {
    const x = base({ costRatio: null, rvol: null });
    const c = components(x);
    expect(c.cost).toBeUndefined();
    expect(c.act).toBeUndefined();
    const w = renormalise(W, ["eff", "setup", "liq", "vol", "flow", "ind"]);
    expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 9);
    expect(w.eff).toBeCloseTo((20 * 100) / 70, 9);
    // (12 + 6 + 5 + 5 + 7 + 2.5) × 100 / 70 = 53.571
    expect(score(x, W).sr).toBeCloseTo(53.5714, 3);
    // OI unknown: s_flow is left out (not half of it)
    expect(components(base({ oiChg1hPct: null })).flow).toBeUndefined();
  });

  test("weights from the settings are used as given", () => {
    const onlyEff = { eff: 1, cost: 0, act: 0, setup: 0, liq: 0, vol: 0, flow: 0, ind: 0 };
    expect(score(base(), onlyEff).sr).toBeCloseTo(60, 9); // the whole 100 on s_eff = 0.6
    expect(renormalise({ ...onlyEff, eff: 0 }, ["eff"])).toEqual({});
  });

  test("penalty «перегрет»: |close − EMA20| > 3 ATR, except for a reversal plan", () => {
    expect(penalties(base({ stretchAtr: 3.5 }))).toEqual([{ code: "overheat", points: 15 }]);
    expect(penalties(base({ stretchAtr: 3 }))).toEqual([]);
    expect(penalties(base({ stretchAtr: 3.5, dSource: "reversalSetup" }))).toEqual([]);
  });

  test("penalty «толпа уже там»: |funding₈ₕ| ≥ 0.05 % in the direction of d", () => {
    expect(penalties(base({ funding8hPct: 0.05 }))).toEqual([{ code: "crowdedFunding", points: 10 }]);
    expect(penalties(base({ funding8hPct: -0.06 }))).toEqual([]);
    expect(penalties(base({ side: "short", funding8hPct: -0.06 }))).toEqual([{ code: "crowdedFunding", points: 10 }]);
    expect(penalties(base({ funding8hPct: 0.049 }))).toEqual([]);
  });

  test("penalty «списание funding»: under 3 minutes to the payment", () => {
    expect(penalties(base({ fundingInMin: 2.9 }))).toEqual([{ code: "fundingSoon", points: 5 }]);
    expect(penalties(base({ fundingInMin: 3 }))).toEqual([]);
    expect(penalties(base({ fundingInMin: -1 }))).toEqual([]); // stale T, already paid
  });

  test("penalty «пила»: CHOP₁₄ > 61.8", () => {
    expect(penalties(base({ chop: 62 }))).toEqual([{ code: "chop", points: 10 }]);
    expect(penalties(base({ chop: 61.8 }))).toEqual([]);
  });

  test("penalties are subtracted, and SR never goes below 0", () => {
    // 52.5 − 15 − 10 − 5 − 10 = 12.5
    expect(score(base({ stretchAtr: 4, funding8hPct: 0.1, fundingInMin: 1, chop: 70 }), W).sr).toBeCloseTo(12.5, 9);
    const weak = base({ er12: 0, costRatio: 1, rvol: 0, signal: null, quoteVol24h: 20e6, natr5: 0.1, oiChg1hPct: 0, cvd1h: -1, rs1hPct: 0 });
    expect(score({ ...weak, stretchAtr: 4, chop: 70 }, W).sr).toBe(0);
  });

  test("thresholds and points from the settings are used as given; a penalty of 0 points is off", () => {
    const t = {
      ...T, natr5: { zeroBelowPct: 0.2, fullFromPct: 0.3, fullToPct: 1, zeroAbovePct: 2 },
      overheatAtr: 5, crowdedFunding8hPct: 0.005, fundingSoonMin: 150, chopThreshold: 35,
      penalties: { overheat: 1, crowdedFunding: 2, fundingSoon: 3, chop: 0 },
    };
    expect(components(base(), t).vol).toBeCloseTo(0.5, 12); // (0.25 − 0.2) / 0.1
    expect(components(base({ natr5: 1.5 }), t).vol).toBeCloseTo(0.5, 12); // (2 − 1.5) / 1
    expect(penalties(base({ stretchAtr: 4 }), t)).toEqual([{ code: "crowdedFunding", points: 2 }, { code: "fundingSoon", points: 3 }]);
    expect(penalties(base({ stretchAtr: 6 }), t)[0]).toEqual({ code: "overheat", points: 1 });
    expect(score(base(), W, t).sr).toBeCloseTo(52.5 - 5, 9);
  });

  test("direction: the Signal, then a reversal plan, then the hour's sign by Direction Mode", () => {
    const sig = { kind: "impulse5m", side: "short" } as const;
    expect(direction(sig, "long", 2, "auto")).toEqual({ side: "short", source: "signal" });
    expect(direction(null, "long", -2, "auto")).toEqual({ side: "long", source: "reversalSetup" });
    expect(direction(null, null, 2, "auto")).toEqual({ side: "long", source: "hourReturn" });
    expect(direction(null, null, -2, "momentum")).toEqual({ side: "short", source: "hourReturn" });
    expect(direction(null, null, 2, "meanReversion")).toEqual({ side: "short", source: "hourReturn" });
    expect(direction(null, null, null, "auto")).toBeNull();
  });
});
