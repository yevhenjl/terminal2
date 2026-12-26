import { beforeEach, expect, test } from "vitest";
import klines from "@/fixtures/binance/klines-BTCUSDT-5m-120.json";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import type { SlopingLine } from "@/lib/levels/sloping";
import type { EqualLevel } from "@/lib/levels/structure";
import type { ShownZone } from "@/lib/levels/zones";
import type { Candle, Hint, TF } from "@/lib/types";
import type { ChartReading } from "./chart-reading";
import { HintEngine } from "./engine";
import { CLIENT_RULES, type ClientHintContext } from "./rules";

// Ticket 33 on 120 recorded 5m candles of BTCUSDT. The indices of the candles where H12, H15 and H17 hold were worked
// out outside this code, straight from the rows of the fixture.

const M5 = 300_000;
const recorded: Candle[] = parseKlineRows(klines.rows, klines.fetchedAt).map((c) => ({ ...c, closed: true }));
const T0 = recorded[0].t;
/** Index of the recorded candle a Hint's marker stands on. */
const at = (h: Hint) => (h.candleTime! - T0) / M5;

let engine: HintEngine<ClientHintContext>;
beforeEach(() => { engine = new HintEngine(CLIENT_RULES); });

interface Step { candles?: readonly Candle[]; now: number; tf?: TF; chart?: Partial<ChartReading> | null; nextFundingAt?: number | null; chopThreshold?: number }
function step({ candles = recorded, now, tf = "5m", chart = {}, nextFundingAt = null, chopThreshold = 61.8 }: Step): Hint[] {
  return engine.step({ symbol: "BTCUSDT", tf }, {
    nowMs: now, nextFundingAt, dataAgeMs: 0, bookLostMs: null, walls: [], pulledWalls: [], repeatedWalls: [], imbalance: null, spread: null, chopThreshold,
    chart: chart && { symbol: "BTCUSDT", tf, candles, fibZone: null, levels: null, vwap: null, sloping: [], structure: null, ...chart },
  }, now).raised;
}
const ids = (hints: Hint[]) => hints.map((h) => h.ruleId);

/** The recording candle by candle: four looks at each while it forms (its volume grows evenly), then its close. */
function replay(chart: Partial<ChartReading> = {}): Hint[] {
  const raised: Hint[] = [];
  recorded.forEach((full, i) => {
    for (const part of [0.1, 0.3, 0.6, 0.9]) {
      const forming = { ...full, h: full.o, l: full.o, c: full.o, qv: full.qv * part, takerBuyQv: full.takerBuyQv * part, closed: false };
      raised.push(...step({ candles: [...recorded.slice(0, i), forming], now: full.t + part * M5, chart }));
    }
    raised.push(...step({ candles: recorded.slice(0, i + 1), now: full.t + M5, chart }));
  });
  return raised;
}

test("the recording: H12 once a candle from the middle of it on, H15 at the close, H17 with its 30 minutes; nothing else", () => {
  const raised = replay();
  const of = (id: string) => raised.filter((h) => h.ruleId === id);
  expect(new Set(ids(raised))).toEqual(new Set(["H12", "H15", "H17"]));

  expect(of("H12").map(at)).toEqual([28, 34, 41, 66, 118]);
  expect(of("H12").every((h) => h.ts === h.candleTime! + 0.6 * M5)).toBe(true);
  expect(of("H12")[0]).toMatchObject({ severity: "info", tf: "5m", text: "Аномальный объём ×4.9", payload: { x: 4.86 } });

  // 119 diverges too, but comes within the 3 candles of 118
  expect(of("H15").map((h) => [at(h), h.payload.side])).toEqual([[27, "short"], [35, "short"], [71, "short"], [101, "short"], [118, "long"]]);
  expect(of("H15").every((h) => h.ts === h.candleTime! + M5)).toBe(true);
  expect(of("H15")[0]).toMatchObject({ severity: "info", text: "Дивергенция цены и CVD: новый максимум только у цены" });
  expect(of("H15")[4].text).toBe("Дивергенция цены и CVD: новый минимум только у цены");

  expect(of("H17").map((h) => (h.ts - T0) / M5 - 1)).toEqual([22, 60, 79, 94]);
  expect(of("H17")[0]).toMatchObject({ severity: "info", payload: { er: 0.013, chop: 64.3 }, text: "Боковик: пробои часто ложные" });
});

test("H17 follows the rating's CHOP threshold from the settings", () => {
  // candle 22: CHOP 64.3
  const at22 = { candles: recorded.slice(0, 23), now: T0 + 23 * M5 };
  expect(ids(step({ ...at22, chopThreshold: 65 }))).not.toContain("H17");
  expect(ids(step({ ...at22, chopThreshold: 64 }))).toContain("H17");
});

test("a missing candle in the window, or too few of them, silences the candle rules", () => {
  const upTo = (i: number) => recorded.slice(0, i + 1);
  const now = recorded[118].t + M5;
  expect(ids(step({ candles: upTo(118), now }))).toEqual(["H12", "H15"]);
  engine = new HintEngine(CLIENT_RULES);
  expect(step({ candles: upTo(118).filter((_, i) => i !== 110), now })).toEqual([]);
  expect(step({ candles: upTo(118).slice(-19), now })).toEqual([]);
  expect(step({ candles: upTo(118), now, chart: null })).toEqual([]);
});

/** The last recorded candles with these after them; plain ones around 45 000. */
const flat = (n: number, last: Partial<Candle>[] = []): Candle[] => Array.from({ length: n + last.length }, (_, i) => ({
  t: T0 + i * M5, o: 45_000, h: 45_010, l: 44_990, c: 45_000, v: 1, qv: 45_000, takerBuyQv: 22_500, trades: 10, closed: true, ...last[i - n],
}));
/** The chart with the price at `c`, `sec` seconds into the newest candle; only the rules the tests below are about can hold. */
const priceAt = (c: number, sec: number, chart: Partial<ChartReading>, tf: TF = "5m") =>
  step({ candles: [...flat(2), { ...flat(1)[0], t: T0 + 2 * M5, c, closed: false }], now: T0 + 2 * M5 + sec * 1000, chart, tf });

test("H08: once when the price comes into the zone, not while it stays; again after 6 candles, in a new zone too", () => {
  const zone = { fibZone: [45_200, 45_100] as const }; // 1.414 is the farther one in «Откат» of a green candle
  expect(priceAt(45_099, 0, zone)).toEqual([]);
  const [hint] = priceAt(45_100, 1, zone);
  expect(hint).toMatchObject({ ruleId: "H08", severity: "warning", tf: "5m", payload: { from: 45_100, to: 45_200, price: 45_100 } });
  expect(priceAt(45_090, 2, zone)).toEqual([]); // 15% of the zone's width of slack
  expect(priceAt(45_150, 1900, zone)).toEqual([]); // still there 6 candles later
  expect(priceAt(45_050, 1901, zone)).toEqual([]);
  expect(ids(priceAt(45_150, 1902, zone))).toEqual(["H08"]);
  expect(priceAt(45_050, 1903, zone)).toEqual([]);
  expect(priceAt(45_150, 3701, { fibZone: [45_120, 45_180] })).toEqual([]); // within the cooldown, though the zone is new
  expect(ids(priceAt(45_150, 3702, { fibZone: [45_120, 45_180] }))).toEqual(["H08"]); // and still in it when that is over
  expect(priceAt(45_150, 6000, { fibZone: null })).toEqual([]);
});

test("H08: a zone that is one price after the rounding to the tick is none", () => {
  expect(priceAt(45_100, 0, { fibZone: [45_100, 45_100] })).toEqual([]);
});

test("H18: once in the 3 minutes before each charge, on whatever timeframe", () => {
  const T = T0 + 8 * 3_600_000;
  const at = (left: number, tf: TF = "5m", charge = T) => step({ candles: flat(3), now: charge - left * 1000, tf, nextFundingAt: charge });
  expect(at(180)).toEqual([]);
  expect(at(179)).toMatchObject([{ ruleId: "H18", severity: "info", payload: { min: 3 }, text: "Расчёт funding через 3 мин, возможна волатильность" }]);
  expect(at(100)).toEqual([]);
  engine.release();
  expect(at(50, "15m")).toEqual([]);
  expect(at(0)).toEqual([]);
  // the page was opened late: the next charge is announced on time all the same
  const next = T + 8 * 3_600_000;
  expect(at(20, "5m", next)).toMatchObject([{ payload: { min: 1 } }]);
  expect(at(179, "5m", next + 8 * 3_600_000)).toHaveLength(1);
  expect(step({ candles: flat(3), now: T0, nextFundingAt: null })).toEqual([]);
});

const zone = (over: Partial<ShownZone> = {}): ShownZone => ({ key: `high:${over.lo ?? 1}`, lo: 45_500, hi: 45_900, role: "R", strength: 7, broken: false, ...over });
const levels = (zones: ShownZone[], over: Partial<NonNullable<ChartReading["levels"]>> = {}) => ({ levels: { htf: "1d" as const, ph: null, pl: null, zones, ...over } });

/** A chart whose candles are made of the prices it was given, `sec` seconds from T0; a candle without any stays at the last one. */
function history() {
  const seen: [number, number][] = [];
  const candles = (tf: TF): Candle[] => {
    const ms = tf === "15m" ? 3 * M5 : M5;
    const out: Candle[] = [];
    let last = seen[0][1];
    for (let t = T0; t <= T0 + seen.at(-1)![0] * 1000; t += ms) {
      const inside = seen.filter(([sec]) => T0 + sec * 1000 >= t && T0 + sec * 1000 < t + ms).map(([, price]) => price);
      const prices = inside.length > 0 ? inside : [last];
      last = prices.at(-1)!;
      out.push({ ...flat(1)[0], t, o: prices[0], h: Math.max(...prices), l: Math.min(...prices), c: last });
    }
    return out;
  };
  return {
    /** The price while nobody looked at this chart. */
    unseen: (price: number, sec: number) => { seen.push([sec, price]); },
    at: (price: number, sec: number, chart: Partial<ChartReading>, tf: TF = "5m") => {
      seen.push([sec, price]);
      return step({ candles: candles(tf), now: T0 + sec * 1000, chart, tf }).filter((h) => h.ruleId === "H21");
    },
  };
}

test("H21: the price in a zone with S ≥ 6 or within 0.2% of it, once until it has been 0.5% away, 15 minutes per level", () => {
  const two = levels([zone(), zone({ lo: 44_000, hi: 44_300, role: "S", strength: 6 })]);
  const { at } = history();
  expect(at(45_400, 0, two)).toEqual([]); // 0.22% below
  const [hint] = at(45_410, 1, two);
  expect(hint).toMatchObject({ ruleId: "H21", severity: "info", payload: { zone: "R", tf: "1d", from: 45_500, to: 45_900, s: 7 }, text: "Цена у зоны 1д 45500–45900 (сила 7)" });
  expect(hint.tf).toBeUndefined(); // a zone is the same one on every timeframe
  expect(at(45_600, 1000, two)).toEqual([]);
  expect(at(45_300, 1200, two)).toEqual([]); // 0.44% below: the card goes, the stay does not end
  expect(at(45_600, 1300, two)).toEqual([]);
  // the other zone is one of its own
  expect(at(44_200, 1310, two)).toMatchObject([{ payload: { zone: "S" } }]);
  expect(at(45_600, 1320, two)).toMatchObject([{ payload: { zone: "R" } }]); // it has been far away
  expect(at(45_000, 1800, two)).toEqual([]);
  expect(at(45_600, 2219, two)).toEqual([]); // away and back within the 15 minutes
  expect(at(45_600, 2220, two)).toHaveLength(1);
});

test("H21: a stay goes on over a switch of the timeframe or of the coin and a reload; what the price did meanwhile counts", () => {
  const one = levels([zone()]);
  const { at, unseen } = history();
  expect(at(45_600, 0, one)).toHaveLength(1);
  engine.release();
  expect(at(45_600, 2000, one, "15m")).toEqual([]);
  const raised = engine.raisedSince(T0);
  expect(raised).toHaveLength(1);
  engine = new HintEngine(CLIENT_RULES);
  engine.recall(raised);
  expect(at(45_610, 4000, one)).toEqual([]);
  unseen(45_000, 5000);
  expect(at(45_600, 6000, one)).toHaveLength(1);
  expect(engine.raisedSince(T0 + 6001 * 1000)).toEqual([]);
});

test("H21: a wide zone is left only a tenth of its width away", () => {
  const wide = levels([zone({ lo: 45_500, hi: 49_500 })]); // 0.5% would be 226 below it
  const { at } = history();
  expect(at(45_600, 0, wide)).toHaveLength(1);
  expect(at(45_110, 1000, wide)).toEqual([]);
  expect(at(45_600, 1001, wide)).toEqual([]);
  expect(at(45_090, 1002, wide)).toEqual([]);
  expect(at(45_600, 1003, wide)).toHaveLength(1);
});

test("H21: candles that do not reach back to the last Hint do not silence it", () => {
  const old = history();
  expect(old.at(45_600, 0, levels([zone()]))).toHaveLength(1);
  const candles = flat(2).map((c, i) => ({ ...c, t: T0 + (100 + i) * M5, o: 45_600, h: 45_600, l: 45_600, c: 45_600 }));
  expect(ids(step({ candles, now: T0 + 102 * M5, chart: levels([zone()]) }))).toEqual(["H21"]);
});

/** How many cards the price at `c` ends, `sec` seconds from T0. */
const endedAt = (c: number, sec: number, chart: Partial<ChartReading>) => {
  const candles = flat(2, [{ c, closed: false }]);
  return engine.step({ symbol: "BTCUSDT", tf: "5m" }, {
    nowMs: T0 + sec * 1000, nextFundingAt: null, dataAgeMs: 0, bookLostMs: null, walls: [], pulledWalls: [], repeatedWalls: [], imbalance: null, spread: null, chopThreshold: 61.8,
    chart: { symbol: "BTCUSDT", tf: "5m", candles, fibZone: null, levels: null, vwap: null, sloping: [], structure: null, ...chart },
  }, T0 + sec * 1000).ended.length;
};

test("H21: a strength of 5 is not enough, but losing one point does not end a stay", () => {
  expect(priceAt(45_600, 0, levels([zone({ strength: 5 })]))).toEqual([]);
  expect(priceAt(45_600, 1, levels([zone({ strength: 6 })]))).toHaveLength(1);
  expect(endedAt(45_600, 1000, levels([zone({ strength: 5 })]))).toBe(0);
  expect(endedAt(45_600, 1001, levels([zone({ strength: 4 })]))).toBe(1);
});

test("H21: its card stays to 0.23% away; a zone rebuilt with other edges is the same zone", () => {
  expect(priceAt(45_410, 0, levels([zone()]))).toHaveLength(1);
  expect(endedAt(45_400, 1000, levels([zone()]))).toBe(0);
  expect(endedAt(45_600, 1002, levels([zone({ lo: 45_499.8, hi: 45_900.2, key: zone().key })]))).toBe(0);
  expect(endedAt(45_390, 1003, levels([zone()]))).toBe(1);
});

test("H21: on a 1h chart a stay can end within the candle of the Hint", () => {
  const candle = (c: number): Candle[] => [{ ...flat(1)[0], h: 45_600, l: 43_000, c, closed: false }];
  const at = (c: number, min: number) => ids(step({ candles: candle(c), now: T0 + min * 60_000, tf: "1h", chart: levels([zone()]) }));
  expect(at(45_600, 5)).toEqual(["H21"]);
  expect(at(45_600, 21)).toEqual([]); // the low of this candle may be from before the Hint
  expect(at(45_250, 22)).toEqual([]); // 0.55% away
  expect(at(45_600, 23)).toEqual(["H21"]);
});

test("a Hint raised while our clock ran ahead does not hold back the next one once it is right", () => {
  engine.recall([{ key: "H08|BTCUSDT|5m", level: "", at: T0 + 7_200_000 }]);
  const chart = { fibZone: [45_100, 45_200] as const };
  expect(priceAt(45_150, 0, chart)).toEqual([]);
  expect(ids(priceAt(45_150, 1800, chart))).toEqual(["H08"]);
});

test("two levels in the same second are two Hints with ids of their own", () => {
  const raised = priceAt(45_600, 0, levels([zone(), zone({ lo: 45_550, hi: 45_950 })]));
  expect(ids(raised)).toEqual(["H21", "H21"]);
  expect(new Set(raised.map((h) => h.id)).size).toBe(2);
});

/** H22 at the close of the last of the candles. */
const closeOf = (last: Partial<Candle>[], chart: Partial<ChartReading>, shift = 0, tf: TF = "5m") => {
  const ms = tf === "5m" ? M5 : 3 * M5;
  const candles = flat(8, last).map((c, i) => ({ ...c, t: T0 + shift * M5 + i * ms }));
  return step({ candles, now: candles.at(-1)!.t + ms, chart, tf }).filter((h) => h.ruleId === "H22");
};
const PH = levels([], { ph: 45_100, pl: 44_900 });

test("H22: a wick over PH and the close back under it; the marker stands on that candle", () => {
  const [hint] = closeOf([{ h: 45_130, c: 45_060 }], PH);
  expect(hint).toMatchObject({
    severity: "warning", tf: "5m", candleTime: T0 + 8 * M5, payload: { side: "short", level: "PH", tf: "1d", price: 45_100 },
    text: "Снятие ликвидности над 1д PH, возврат под уровень: возможен разворот",
  });
});

test("H22: the close beyond the level and the next candle's close back is a sweep too; a third candle is too late", () => {
  const out = { h: 45_150, c: 45_120 };
  expect(closeOf([out], PH)).toEqual([]);
  expect(closeOf([out, { o: 45_120, h: 45_125, c: 45_080 }], PH)).toHaveLength(1);
  engine = new HintEngine(CLIENT_RULES);
  expect(closeOf([out, out, { o: 45_120, h: 45_125, c: 45_080 }], PH)).toEqual([]);
});

test("H22: no sweep without a wick beyond the level; a close exactly on it is back", () => {
  expect(closeOf([{ h: 45_100, c: 45_060 }], PH)).toEqual([]);
  expect(closeOf([{ h: 45_101, c: 45_100 }], PH)).toHaveLength(1);
});

test("H22: a price that lives beyond the level and tests it from there sweeps nothing", () => {
  const above = { o: 45_200, h: 45_220, l: 45_150, c: 45_200 };
  expect(closeOf([above, above, { o: 45_200, h: 45_210, c: 45_050 }], PH)).toEqual([]);
  // one close inside does not make it a newcomer
  expect(closeOf([above, above, above, { o: 45_200, h: 45_210, c: 45_050 }, { h: 45_101, c: 45_020 }], PH)).toEqual([]);
});

/** The chart `sec` seconds after the last of these candles closed, the price now at `c`. */
const later = (last: Partial<Candle>[], sec: number, c: number, chart: Partial<ChartReading> = {}) => {
  const candles = flat(20, last);
  const t = candles.at(-1)!.t + M5;
  return step({ candles: [...candles, { ...flat(1)[0], t, c, qv: 1, closed: false }], now: t + sec * 1000, chart });
};

test("H15 and H22 are news of the close only: a chart opened later says nothing about it", () => {
  const wick = [{ h: 45_130, c: 45_060, takerBuyQv: 0 }]; // a new High with sellers behind it
  expect(ids(later(wick, 61, 45_060, PH))).toEqual([]);
  expect(ids(later(wick, 60, 45_060, PH))).toEqual(["H15", "H22"]);
  engine = new HintEngine(CLIENT_RULES);
  expect(ids(later(wick, 5, 45_101, PH))).toEqual(["H15"]); // the price is beyond the level again
});

test("H22: one Hint a side for one candle, PH before the zone around it", () => {
  const both = levels([zone({ lo: 45_050, hi: 45_110 })], { ph: 45_100, pl: 44_900 });
  expect(closeOf([{ h: 45_130, c: 45_060 }], both)).toMatchObject([{ payload: { level: "PH" } }]);
  expect(closeOf([{ l: 44_880, h: 45_130, c: 45_000 }], both, 6)).toMatchObject([{ payload: { level: "PH" } }, { payload: { level: "PL" } }]);
});

test("H22: under PL, and beyond the outer edge of a strong zone; a weak zone does not count", () => {
  expect(closeOf([{ l: 44_880, c: 44_950 }], PH)).toMatchObject([
    { payload: { side: "long", level: "PL" }, text: "Снятие ликвидности под 1д PL, возврат над уровень: возможен разворот" },
  ]);
  const support = zone({ lo: 44_800, hi: 45_050, role: "S", strength: 6 });
  const dip = [{ l: 44_780, c: 44_950 }];
  expect(closeOf(dip, levels([support]))).toMatchObject([
    { payload: { side: "long", level: "zone", price: 44_800, s: 6 }, text: "Снятие ликвидности под зоной 1д S6, возврат над уровень: возможен разворот" },
  ]);
  engine = new HintEngine(CLIENT_RULES);
  expect(closeOf(dip, levels([{ ...support, strength: 5 }]))).toEqual([]);
  expect(closeOf([{ h: 45_120, c: 45_060 }], levels([zone({ lo: 45_050, hi: 45_100 })]))).toMatchObject([{ payload: { side: "short", price: 45_100 } }]);
});

test("H22: 30 minutes per level, another level in between is not silenced", () => {
  const wick = [{ h: 45_130, c: 45_060 }];
  expect(closeOf(wick, PH)).toHaveLength(1);
  expect(closeOf(wick, PH, 1)).toEqual([]);
  expect(closeOf([{ l: 44_880, c: 44_950 }], PH, 2)).toMatchObject([{ payload: { level: "PL" } }]);
  expect(closeOf(wick, PH, 5)).toEqual([]);
  expect(closeOf(wick, PH, 6)).toMatchObject([{ payload: { level: "PH" } }]);
  // the same level on another timeframe
  engine.release();
  expect(closeOf(wick, PH, -8, "15m")).toEqual([]);
});

test("H26: beyond 2.5σ of the session VWAP, by side; again after 30 minutes; silent while the session is young", () => {
  const vwap = (over = {}) => ({ vwap: { vwap: 44_500, sigma: 200, minutes: 600, ...over } });
  expect(priceAt(45_000, 0, vwap())).toEqual([]); // exactly 2.5σ
  expect(priceAt(45_001, 1, vwap({ minutes: 29 }))).toEqual([]);
  expect(priceAt(45_001, 2, vwap({ sigma: 0 }))).toEqual([]);
  const [hint] = priceAt(45_010, 3, vwap());
  expect(hint).toMatchObject({ ruleId: "H26", severity: "info", payload: { band: "upper", pct: 1.15 }, text: "Цена за VWAP +2.5σ (+1.15%), растяжение" });
  expect(hint.tf).toBeUndefined();
  expect(priceAt(45_010, 1802, vwap())).toEqual([]);
  expect(priceAt(44_980, 1803, vwap())).toEqual([]); // 2.4σ keeps a Hint but does not repeat it
  expect(priceAt(45_010, 1804, vwap())).toHaveLength(1);
  expect(priceAt(43_900, 4000, vwap())).toMatchObject([{ payload: { band: "lower" }, text: "Цена за VWAP -2.5σ (-1.35%), растяжение" }]);
});

const sloping = (over: Partial<SlopingLine> = {}): SlopingLine =>
  ({ key: "high:1:2:3", edge: "high", t1: T0, p1: 45_000, slope: 0, atr: 1000, touches: 3, brokenAt: T0, left: true, ...over });

test("H30: the price is back within 0.15 ATR(4h) of a broken line it had left; one Hint a line, on every timeframe", () => {
  const h30 = (c: number, sec: number, lines: SlopingLine[], tf: TF = "5m") => step({ candles: flat(2, [{ c, closed: false }]), now: T0 + sec * 1000, tf, chart: { sloping: lines } }).filter((h) => h.ruleId === "H30");
  expect(h30(45_160, 0, [sloping()])).toEqual([]);
  expect(h30(45_140, 1, [sloping({ left: false })])).toEqual([]);
  expect(h30(45_140, 2, [sloping({ brokenAt: null, left: false })])).toEqual([]);
  const [hint, ...rest] = h30(45_140, 3, [sloping()]);
  expect(rest).toEqual([]);
  expect(hint).toMatchObject({ severity: "info", text: "Цена вернулась к пробитой 4ч наклонной 45000 (3 касания)", payload: { edge: "high", price: 45_000, touches: 3 } });
  expect(hint.payload.side).toBeUndefined();
  expect(hint.tf).toBeUndefined();
  // away and back, another timeframe, a day later: the same line is not told of again; another one is
  expect([...h30(47_000, 60, [sloping()]), ...h30(45_000, 120, [sloping()]), ...h30(45_000, 180, [sloping()], "1h"), ...h30(45_000, 86_400, [sloping()])]).toEqual([]);
  expect(h30(45_000, 86_460, [sloping(), sloping({ key: "low:1:2:3", edge: "low" })])).toHaveLength(1);
});

test("H30 follows the slope: the line is where it is now, not where it was broken", () => {
  const falling = sloping({ slope: -1 / 60_000 }); // 1 USDT a minute
  const at = (c: number, min: number) => step({ candles: flat(2, [{ c, closed: false }]), now: T0 + min * 60_000, chart: { sloping: [falling] } }).filter((h) => h.ruleId === "H30");
  expect(at(45_000, 600)).toEqual([]);
  expect(at(44_400, 600)).toMatchObject([{ payload: { price: 44_400 } }]);
});

const sweptLevel = (at: number, over: Partial<EqualLevel> = {}): EqualLevel =>
  ({ key: "low:swept:1", edge: "low", price: 44_900, t: T0, swept: { t: at - 900_000, at, bos: null }, ...over });

test("H31 and H32: a sweep of equal lows and the BOS that answers it, each once, on every timeframe, without a side", () => {
  const said = (sec: number, equals: EqualLevel[], tf: TF = "5m") => step({ candles: flat(2), now: T0 + sec * 1000, tf, chart: { structure: { equals } } }).filter((h) => h.ruleId === "H31" || h.ruleId === "H32");
  expect(said(0, [sweptLevel(T0, { swept: null })])).toEqual([]);
  const [hint, ...rest] = said(5, [sweptLevel(T0)]);
  expect(rest).toEqual([]);
  expect(hint).toMatchObject({ ruleId: "H31", severity: "info", text: "Сняты равные минимумы 44900, закрытие обратно", payload: { edge: "low", price: 44_900 } });
  expect(hint.payload.side).toBeUndefined();
  expect(hint.tf).toBeUndefined();
  expect([...said(20, [sweptLevel(T0)], "1h"), ...said(1800, [sweptLevel(T0)])]).toEqual([]);
  const bos = { price: 45_100, from: T0, at: T0 + 3_600_000 };
  expect(said(3610, [sweptLevel(T0, { swept: { t: T0, at: T0, bos } })])).toMatchObject([{ ruleId: "H32", text: "BOS 15m вверх через 45100 после снятия EQL" }]);
  const high = sweptLevel(T0 + 3_600_000, { key: "high:swept:2", edge: "high", swept: { t: T0, at: T0 + 3_600_000, bos } });
  expect(said(3620, [high]).map((h) => h.text)).toEqual(["Сняты равные максимумы 44900, закрытие обратно", "BOS 15m вниз через 45100 после снятия EQH"]);
});

test("H31 and H32 are news of the close only: a layer switched on later says nothing about it", () => {
  const bos = { price: 45_100, from: T0, at: T0 };
  expect(ids(step({ candles: flat(2), now: T0 + 61_000, chart: { structure: { equals: [sweptLevel(T0, { swept: { t: T0, at: T0, bos } })] } } }))).toEqual([]);
});
