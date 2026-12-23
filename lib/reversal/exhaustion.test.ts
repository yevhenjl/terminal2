import { describe, expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { exhaustionComponents, exhaustionScore, isTrendFed, REVERSAL_COMPONENTS, type ExhaustionInput } from "./exhaustion";
import { M5_MS } from "./leg";

const MIN = 60_000;
const DAY = 1_800_057_600_000; // 00:00 UTC
const T0 = DAY + 10 * 60 * MIN; // A
const k = (t: number, o: number, h: number, l: number, c: number, qv = 100, share = 0.5): Candle =>
  ({ t, o, h, l, c, v: qv / c, qv, takerBuyQv: qv * share, trades: 1, closed: true });
const flat = (from: number, n: number, step = M5_MS) => Array.from({ length: n }, (_, i) => k(from + i * step, 100, 100.5, 99.5, 100));

/** 40 calm candles, a leg of three (the volume peaks in the second), and what came after. */
const leg = (peakQv = 500, ...after: Candle[]) => [
  ...flat(T0 - 40 * M5_MS, 40),
  k(T0, 100, 102, 99.5, 102, 200, 0.7), k(T0 + M5_MS, 102, 104, 102, 104, peakQv, 0.7), k(T0 + 2 * M5_MS, 104, 106, 104, 105.8, 200, 0.7),
  ...after,
];
const input = (over: Partial<ExhaustionInput> = {}): ExhaustionInput => ({
  up: true, a: { t: T0, price: 99.5 }, b: { t: T0 + 2 * M5_MS, price: 106 }, prev: null, atr: 1, bAt: T0 + 3 * M5_MS - 1000,
  closed5m: leg(), forming5m: null, candles1m: null, oiLegPct: null, funding8hPct: null, liquidation: null, cascadeUsdt: null,
  levels: null, btcChg15mPct: null, ...over,
});
const value = (key: (typeof REVERSAL_COMPONENTS)[number], over: Partial<ExhaustionInput>) => exhaustionComponents(input(over))[key]?.value;

/** The same market upside down around 100. */
const flip = (c: Candle): Candle => ({ ...c, o: 200 - c.o, h: 200 - c.l, l: 200 - c.h, c: 200 - c.c, takerBuyQv: c.qv - c.takerBuyQv });
const down = (closed5m: Candle[]): Partial<ExhaustionInput> =>
  ({ up: false, a: { t: T0, price: 100.5 }, b: { t: T0 + 2 * M5_MS, price: 94 }, closed5m: closed5m.map(flip) });

describe("the score", () => {
  test("every weight counts: 95 in all, normalised to 100", () => {
    const all = Object.fromEntries(REVERSAL_COMPONENTS.map((c) => [c, 1]));
    expect(exhaustionScore(all)).toBe(100);
    expect(exhaustionScore({ ...all, vwap: 0.5 })).toBeCloseTo((87.5 / 95) * 100, 9);
  });

  test("a component without data leaves with its weight; nothing known is 0", () => {
    expect(exhaustionScore({ vwap: 1, ema: 0 })).toBeCloseTo(60, 9); // 15 of 25
    expect(exhaustionScore({ candle: 1 })).toBe(100);
    expect(exhaustionScore({})).toBe(0);
  });

  test("only what has data is listed", () => {
    expect(Object.keys(exhaustionComponents(input()))).toEqual(["ema", "climax", "flow", "candle"]);
  });
});

describe("vwap", () => {
  // from 00:00 to B: half of the volume at 99, half at 101, so VWAP 100 and σ 1; the top itself weighs nothing
  const session = (top: number) => [
    ...Array.from({ length: 600 }, (_, i) => { const p = i % 2 ? 101 : 99; return k(DAY + i * MIN, p, p, p, p, p); }),
    k(T0 + 10 * MIN, top, top, top, top, 1e-9),
  ];
  const at = (top: number) => value("vwap", { candles1m: session(top), b: { t: T0 + 10 * MIN, price: top } });

  test("the minute of the top is not in yet: the VWAP of the minutes before it, not «нет данных»", () => {
    const before = session(102.5).slice(0, -1);
    expect(value("vwap", { candles1m: before, b: { t: T0 + 10 * MIN, price: 102.5 } })).toBeCloseTo(1, 6);
  });

  test("0 up to 1.5σ, full from 2.5σ, in between in proportion", () => {
    expect(at(101.4)).toBe(0);
    expect(at(102)).toBeCloseTo(0.5, 6);
    expect(at(102.5)).toBeCloseTo(1, 6);
    expect(at(110)).toBe(1);
  });

  test("a drop is measured below the VWAP", () => {
    expect(value("vwap", { up: false, candles1m: session(98), b: { t: T0 + 10 * MIN, price: 98 } })).toBeCloseTo(0.5, 6);
    expect(value("vwap", { up: false, candles1m: session(103), b: { t: T0 + 10 * MIN, price: 103 } })).toBe(0);
  });

  test("no data in the first half hour of the UTC day, nor without the candles since its start", () => {
    const early = [k(DAY, 100, 101, 99, 100), k(DAY + M5_MS, 100, 106, 100, 105)];
    expect(value("vwap", { closed5m: early, b: { t: DAY + M5_MS, price: 106 } })).toBeUndefined();
    expect(value("vwap", {})).toBeUndefined(); // 40 candles reach back 200 minutes of 610
  });
});

test("ema: B at least 3·ATR₅ from EMA20", () => {
  // the EMA20 of 20 candles at 100, then 102, 104, 105.8: 101.0 and a bit
  expect(value("ema", { atr: 1.6 })).toBe(1);
  expect(value("ema", { atr: 1.7 })).toBe(0);
  expect(value("ema", { ...down(leg()), atr: 1.6 })).toBe(1);
  expect(value("ema", { closed5m: leg().slice(-10) })).toBeUndefined();
});

test("climax: a candle of the leg at RVOL ≥ 4, and the last two after it at most 0.6 of it", () => {
  // the 20 candles before the peak average (19 · 100 + 200) / 20 = 105
  const [a, b] = [k(T0 + 3 * M5_MS, 105.8, 105.9, 105, 105.2, 200), k(T0 + 4 * M5_MS, 105.2, 105.6, 105, 105.4, 200)];
  expect(value("climax", { closed5m: leg(500, a) })).toBe(1); // 4.8×, then 200 and 200
  expect(value("climax", { closed5m: leg(419, a) })).toBe(0); // 3.99×
  expect(value("climax", { closed5m: leg(500) })).toBe(0); // only one closed candle after the peak
  expect(value("climax", { closed5m: leg(500, a, { ...b, qv: 301 }) })).toBe(0);
  expect(value("climax", { closed5m: leg(500, a, { ...b, qv: 300 }) })).toBe(1);
  expect(value("climax", { closed5m: leg(500, a).slice(-10) })).toBeUndefined(); // no 20 candles before it
});

describe("flow", () => {
  test("takers on the other side in the last closed 5m candle, at the top or after it", () => {
    const sold = (t: number, share: number) => k(t, 105.8, 105.9, 105, 105.2, 100, share);
    expect(value("flow", { closed5m: leg(500, sold(T0 + 3 * M5_MS, 0.49)) })).toBe(1);
    expect(value("flow", { closed5m: leg(500, sold(T0 + 3 * M5_MS, 0.5)) })).toBe(0);
    // the top is in the forming candle: the last closed one says nothing about it
    expect(value("flow", { closed5m: leg(500, sold(T0 + 3 * M5_MS, 0.4)), b: { t: T0 + 4 * M5_MS, price: 107 } })).toBe(0);
    expect(value("flow", down(leg(500, sold(T0 + 3 * M5_MS, 0.49))))).toBe(1);
  });

  test("a new high of the price without one of the CVD on 1m", () => {
    const minutes = (lastShare: number) => [
      ...flat(T0, 10, MIN).map((c, i) => ({ ...c, h: 100 + i, takerBuyQv: 60 })),
      k(T0 + 10 * MIN, 109, 110, 108, 109, 500, 0.2), k(T0 + 11 * MIN, 109, 111, 109, 110, 100, lastShare),
    ];
    const over = { b: { t: T0 + 10 * MIN, price: 111 }, closed5m: leg() };
    expect(value("flow", { ...over, candles1m: minutes(0.9) })).toBe(1); // −300, then +80
    expect(value("flow", { ...over, candles1m: minutes(0.9).map((c) => ({ ...c, takerBuyQv: 0.7 * c.qv })) })).toBe(0);
    // a higher top in a 5m candle that has no minute yet: what the minutes said a second ago still holds
    const higher = { ...over, b: { t: T0 + 15 * MIN, price: 112 } };
    expect(value("flow", { ...higher, candles1m: minutes(0.9) })).toBe(1);
    // also when the last top was some minutes ago
    const faded = [12, 13, 14].map((i) => k(T0 + i * MIN, 109, 109.5, 108, 109, 100, 0.5));
    expect(value("flow", { ...higher, candles1m: [...minutes(0.9), ...faded] })).toBe(1);
    // the CVD at its own high goes with the price
    expect(value("flow", { ...higher, candles1m: minutes(0.9).map((c) => ({ ...c, takerBuyQv: 0.7 * c.qv })) })).toBe(0);
  });
});

test("oiFunding: OI −1% over the leg, or +3% with the funding against the crowd for half of it", () => {
  const at = (oiLegPct: number | null, funding8hPct: number | null, up = true) => value("oiFunding", { oiLegPct, funding8hPct, up });
  expect(at(-1, null)).toBe(1);
  expect(at(-0.9, 0.1)).toBe(0);
  expect(at(3, 0.03)).toBe(0.5);
  expect(at(3, 0.029)).toBe(0);
  expect(at(2.9, 0.1)).toBe(0);
  expect(at(3, null)).toBeUndefined();
  expect(at(null, 0.1)).toBeUndefined();
  expect(at(3, -0.03, false)).toBe(0.5); // a drop: the shorts pay
  expect(at(3, 0.03, false)).toBe(0);
});

test("liq: a cascade at the top that fell below 20% of its peak within 2 minutes", () => {
  const bAt = T0 + 3 * M5_MS;
  const peak = { at: bAt, usdt: 200_000, fadedAt: bAt + 2 * MIN };
  const at = (over: Partial<typeof peak> | null, cascadeUsdt: number | null = 150_000) =>
    value("liq", { bAt, cascadeUsdt, liquidation: over && { ...peak, ...over } });
  expect(at({})).toBe(1);
  expect(at({ usdt: 149_999 })).toBe(0);
  expect(at({ fadedAt: bAt + 2 * MIN + 1 })).toBe(0);
  expect(value("liq", { bAt, cascadeUsdt: 1, liquidation: { ...peak, fadedAt: null } })).toBe(0);
  expect(at({ at: bAt - 5 * MIN - 1, fadedAt: bAt - 5 * MIN })).toBe(0);
  expect(at({}, null)).toBeUndefined();
  expect(at(null)).toBeUndefined(); // the top was before anyone watched
  expect(value("liq", { liquidation: "none" })).toBe(0);
});

test("level: B in a strong zone, within 0.2% of PDH, or in the 1.414–1.618 of the leg before", () => {
  const levels = { zones: [{ lo: 105.9, hi: 106.4, role: "R" as const, strength: 6 }], ph: null, pl: null };
  expect(value("level", { levels })).toBe(1);
  expect(value("level", { levels: { ...levels, zones: [{ ...levels.zones[0], strength: 5 }] } })).toBe(0);
  const none = { zones: [], ph: null, pl: null };
  expect(value("level", { levels: { ...none, ph: 106.2 } })).toBe(1);
  expect(value("level", { levels: { ...none, ph: 106.3 } })).toBe(0);
  expect(value("level", { levels: { ...none, pl: 106 } })).toBe(0); // the Low is for a drop
  // 96 → 102.5: 1.414 is 105.19, 1.618 is 106.52
  const prev = { from: { t: 0, price: 96 }, to: { t: 1, price: 102.5 } };
  expect(value("level", { levels: none, prev })).toBe(1);
  expect(value("level", { levels: none, prev, b: { t: T0 + 2 * M5_MS, price: 106.6 } })).toBe(0);
  expect(value("level", { prev })).toBe(1); // known without the daily levels
  expect(value("level", {})).toBeUndefined();
});

test("candle: half of the top's candle is wick, or the next one swallows its body", () => {
  const top = T0 + 2 * M5_MS;
  const withTop = (c: Candle, ...after: Candle[]) => ({ closed5m: [...leg().slice(0, -1), c, ...after] });
  expect(value("candle", withTop(k(top, 104, 106, 104, 105)))).toBe(1);
  expect(value("candle", withTop(k(top, 104, 106, 104, 105.1)))).toBe(0);
  const body = k(top, 104, 106, 104, 105.8);
  expect(value("candle", withTop(body, k(top + M5_MS, 105.8, 105.9, 103.5, 103.9)))).toBe(1);
  expect(value("candle", withTop(body, k(top + M5_MS, 105.8, 105.9, 103.9, 104.1)))).toBe(0);
  expect(value("candle", { b: { t: T0 + 3 * M5_MS, price: 107 } })).toBe(0); // B's candle is not closed
  expect(value("candle", down(withTop(k(top, 104, 106, 104, 105)).closed5m))).toBe(1);
});

test("btc: did not go more than 0.5% the same way in 15 minutes", () => {
  expect(value("btc", { btcChg15mPct: 0.5 })).toBe(1);
  expect(value("btc", { btcChg15mPct: 0.51 })).toBe(0);
  expect(value("btc", { btcChg15mPct: 0.51, up: false })).toBe(1);
  expect(value("btc", { btcChg15mPct: -0.51, up: false })).toBe(0);
  expect(value("btc", { btcChg15mPct: null })).toBeUndefined();
});

test("a trend that is fed: OI up since A and the CVD at its high while the price still makes B", () => {
  expect(isTrendFed(input({ oiLegPct: 1 }))).toBe(true);
  expect(isTrendFed(input({ oiLegPct: 0.9 }))).toBe(false);
  expect(isTrendFed(input({ oiLegPct: null }))).toBe(false);
  const sold = k(T0 + 3 * M5_MS, 105.8, 105.9, 105, 105.2, 100, 0.4);
  expect(isTrendFed(input({ oiLegPct: 5, closed5m: leg(500, sold) }))).toBe(false);
  // a candle closed without a new top
  const bought = { ...sold, takerBuyQv: 60 };
  expect(isTrendFed(input({ oiLegPct: 5, closed5m: leg(500, bought) }))).toBe(false);
  // the forming candle's delta changes its sign by the second: it does not count
  expect(isTrendFed(input({ oiLegPct: 5, forming5m: { ...sold, closed: false } }))).toBe(true);
  expect(isTrendFed(input({ ...down(leg()), oiLegPct: 1 }))).toBe(true);
});
