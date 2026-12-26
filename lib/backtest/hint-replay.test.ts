import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { buildFibGrid } from "@/lib/fib/levels";
import type { ChartReading } from "@/lib/hints/chart-reading";
import { HintEngine } from "@/lib/hints/engine";
import { CLIENT_RULES, HINT_RULE_IDS, SERVER_RULES } from "@/lib/hints/rules";
import { vwapFrom } from "@/lib/indicators/vwap";
import { approximatePoc, levelLines, periodLevels } from "@/lib/levels/period";
import { buildZones, chartConfluences, pickZones, scoreZones } from "@/lib/levels/zones";
import { relativeToBenchmark } from "@/lib/rating/rating-engine";
import { minutePath } from "@/lib/screener/minute-path";
import type { Candle, OIPoint } from "@/lib/types";
import { Benchmark } from "./benchmark";
import { HINT_SIDES, isHistoryHint } from "./hint-sides";
import { HintReplay, tickOf, type RaisedHint } from "./hint-replay";
import { packMinutes, type SymbolHistory } from "./history";
import { replay } from "./replay";
import { aggregate, dailySwings, HOUR_MS, madeUpMinutes, MIN_MS } from "./testing/market";

const DAY_MS = 24 * HOUR_MS;
const M5 = 5 * MIN_MS;
const START = Date.parse("2026-11-10T00:00:00Z");
const TICK = 0.01;
const CHOP = 61.8;
const DAYS = 3;

const minutes = madeUpMinutes(START, DAYS * 1440, 7);
// a benchmark whose moves the coin follows with a β above 1, so that H20 may come
const follow = (x: number) => 50_000 * (x / 100) ** 0.8;
const btc = minutes.map((m) => ({ ...m, o: follow(m.o), h: follow(m.h), l: follow(m.l), c: follow(m.c) }));
const daily = dailySwings(START + DAYS * DAY_MS, 83);
const oi: OIPoint[] = Array.from({ length: DAYS * 288 }, (_, i) => ({ t: START + i * M5, oi: 1000 + 60 * Math.sin(i / 3), oiUsdt: 0 }));
const ratios = Array.from({ length: DAYS * 288 }, (_, i) => ({ t: START + i * M5, ratio: 2.4 + Math.sin(i / 40) }));
const historyOf = (list: Candle[], over: Partial<SymbolHistory> = {}): SymbolHistory =>
  ({ symbol: "AUSDT", from: START, minutes: packMinutes(list), daily, oi, ratios, hourly: [], ...over });

type Told = { ts: number; hint: string; side: string; payload: object };
const told = (ts: number, { hint, side }: Pick<RaisedHint, "hint" | "side">): Told => ({ ts, hint: hint.ruleId, side, payload: hint.payload });

function replayed(history: SymbolHistory, from = START, bench: Candle[] | null = btc): Told[] {
  const out: Told[] = [];
  replay(history, {
    impulse: false, breakout: false, impulseMode: "move",
    hints: (points) => new HintReplay(history, points, bench && new Benchmark(packMinutes(bench)), CHOP, from),
  }, (event) => { if (event.kind === "hint") out.push(told(event.ts, event.event)); });
  return out;
}

/** The same by definition: at every look all that the chart and the server show is worked out anew from the minutes. */
function byDefinition(): Told[] {
  const out: Told[] = [];
  const chart = new HintEngine(CLIENT_RULES.filter((r) => isHistoryHint(r.id)));
  const server = new HintEngine(SERVER_RULES.filter((r) => isHistoryHint(r.id)));
  const bars = aggregate(minutes, M5);
  const closes = new Map(aggregate(btc, M5).map((b) => [b.t, b.c]));
  let bar: { t: number; beta: number | null; known: OIPoint[]; poc: number | null } | null = null;
  minutes.forEach((m, i) => {
    const day = Math.floor(m.t / DAY_MS) * DAY_MS;
    const barT = Math.floor(m.t / M5) * M5;
    const closed = bars.slice(0, (barT - START) / M5).slice(-DEFAULTS.warmup.limits["5m"]);
    const dayBars = bars.slice(0, (day - START) / M5).slice(-DEFAULTS.warmup.limits["5m"]);
    const closedDays = daily.filter((d) => d.t < day);
    const today = minutes.slice((day - START) / MIN_MS, i);
    const grid = closed.length > 0 && buildFibGrid(closed, {
      orientation: "extension", anchorMode: "candle", forming: false, manualT: null, tickSize: TICK, tfMs: M5, nowMs: m.t,
      ks: DEFAULTS.fib.levels, doji: DEFAULTS.fib.doji, zigzag: DEFAULTS.fib.zigzag,
    });
    const at = (k: number) => (grid ? grid.levels.find((l) => l.k === k)!.price : null);
    const fibZone = grid ? [at(1.414)!, at(1.618)!] as const : null;
    const zones = buildZones(closedDays, "1d", DEFAULTS.levels.atrPeriod)!;
    // the same for the whole candle
    if (bar?.t !== barT) {
      const atr = zones.atr;
      const poc = approximatePoc(dayBars, day - DAY_MS, day, atr * DEFAULTS.levels.pocBinAtr);
      bar = {
        t: barT, beta: relativeToBenchmark("AUSDT", closed, closes, null).betaValue, known: oi.filter((p) => p.t + M5 <= m.t),
        poc: poc === null ? null : Math.round(poc / TICK) * TICK,
      };
    }
    const { beta, known, poc } = bar;
    minutePath(m).forEach(({ sec, price }, j, path) => {
      if (closed.length === 0) return;
      const ts = m.t + sec * 1000;
      const seen = path.slice(0, j + 1).map((p) => p.price);
      const part = { ...m, h: Math.max(...seen), l: Math.min(...seen), c: price, v: (m.v * j) / 3, qv: (m.qv * j) / 3, takerBuyQv: (m.takerBuyQv * j) / 3, trades: Math.round((m.trades * j) / 3) };
      const [forming] = aggregate([...minutes.slice((barT - START) / MIN_MS, i), part], M5);
      const [current] = aggregate([...today, part], DAY_MS);
      const levels = periodLevels([...closedDays, { ...current, closed: false }], "1d", ts, DEFAULTS.levels.atrPeriod)!;
      const lines = levelLines(levels, poc, DEFAULTS.levels.showPc);
      const vwap = vwapFrom([...today, part], day, [1, 2, 2.5]).at(-1);
      const candles = [...closed, { ...forming, closed: false }];
      const reading: ChartReading = {
        symbol: "AUSDT", tf: "5m", candles, fibZone,
        levels: { htf: "1d", ph: levels.ph, pl: levels.pl, zones: pickZones(scoreZones(zones, chartConfluences(lines, fibZone), TICK), zones.atr, price) },
        vwap: vwap ? { vwap: vwap.vwap, sigma: vwap.upper1 - vwap.vwap, minutes: today.length + 1 } : null,
        sloping: [], structure: null,
      };
      const btcNow = minutePath(btc[i])[j].price;
      const btcBefore = i >= 5 ? minutePath(btc[i - 5])[j].price : null;
      const last = known.at(-1);
      const before = last && known.find((p) => p.t === last.t - 15 * MIN_MS);
      const raised = [
        ...chart.step({ symbol: "AUSDT", tf: "5m" }, {
          nowMs: ts, chart: reading, nextFundingAt: null, dataAgeMs: 0, bookLostMs: null, walls: [], pulledWalls: [], repeatedWalls: [], imbalance: null, spread: null, chopThreshold: CHOP,
        }, ts).raised,
        ...server.step({ symbol: "AUSDT" }, {
          oiChg15mPct: before ? (last.oi / before.oi - 1) * 100 : null,
          priceChg15mPct: i >= 15 ? (price / minutes[i - 15].o - 1) * 100 : null,
          liquidations: { long: 0, short: 0 }, cascadeUsdt: null, funding8hPct: null,
          longShortRatio: ratios.filter((r) => r.t + 10_000 <= ts).at(-1)?.ratio ?? null, // it is out 10 s after its time
          btcChg5mPct: btcBefore === null ? null : (btcNow / btcBefore - 1) * 100,
          // the screener has a β for the coins of the Universe only
          beta: turnoverBefore(i) >= 20_000_000 && i >= 50 * 60 && beta !== null ? Math.round(beta * 100) / 100 : null,
        }, ts).raised,
      ];
      for (const hint of raised) if (isHistoryHint(hint.ruleId)) out.push(told(ts, { hint, side: HINT_SIDES[hint.ruleId].side(hint.payload, { candles }) }));
    });
  });
  return out;
}
const turnoverBefore = (i: number) => minutes.slice(Math.max(0, i - 1440), i).reduce((sum, m) => sum + m.qv, 0);

/** Rounding of the running sums may differ in the last digit. */
const rounded = (list: Told[]) => list.map((t) => ({ ...t, payload: JSON.parse(JSON.stringify(t.payload, (_, v) => (typeof v === "number" ? Number(v.toPrecision(9)) : v))) }));

test("the Hints of the replay are those of the live rules on what the chart and the server would show", () => {
  const raised = replayed(historyOf(minutes));
  expect(rounded(raised)).toEqual(rounded(byDefinition()));
  // the market is one in which they all come up but H04, which comes from the Breakout
  expect(new Set(raised.map((h) => h.hint))).toEqual(new Set(Object.keys(HINT_SIDES).filter((id) => id !== "H04")));
}, 60_000);

test("no Hint knows of the minutes to come", () => {
  const cut = 2 * 1440 + 333;
  const all = replayed(historyOf(minutes));
  const part = replayed(historyOf(minutes.slice(0, cut), { oi: oi.filter((p) => p.t + M5 <= START + cut * MIN_MS) }));
  expect(part.length).toBeGreaterThan(50);
  expect(part).toEqual(all.filter((h) => h.ts < START + cut * MIN_MS));
});

test("what the history lacks silences the Hints that need it, not the others", () => {
  const ids = (history: SymbolHistory, bench: Candle[] | null = btc) => new Set(replayed(history, START, bench).map((h) => h.hint));
  expect(ids(historyOf(minutes, { oi: [], ratios: [], daily: [] }), null)).toEqual(new Set(["H08", "H12", "H15", "H17", "H26"]));
});

test("after missing minutes there is no VWAP until the next day", () => {
  const hole = (t: number) => t >= START + 1440 * MIN_MS + 60 * MIN_MS && t < START + 1440 * MIN_MS + 70 * MIN_MS;
  const days = replayed(historyOf(minutes.filter((m) => !hole(m.t)))).filter((h) => h.hint === "H26").map((h) => Math.floor((h.ts - START) / DAY_MS));
  const whole = replayed(historyOf(minutes)).filter((h) => h.hint === "H26").map((h) => Math.floor((h.ts - START) / DAY_MS));
  expect(new Set(whole)).toEqual(new Set([0, 1, 2]));
  expect(new Set(days)).toEqual(new Set([0, 2]));
});

test("the Hints are looked at from the time they are asked for", () => {
  const from = START + 2 * DAY_MS;
  const late = replayed(historyOf(minutes), from);
  expect(late.length).toBeGreaterThan(20);
  expect(Math.min(...late.map((h) => h.ts))).toBeGreaterThanOrEqual(from);
});

test("the side of a trade: what each Hint speaks for", () => {
  const candle = (o: number, h: number, l: number, c: number): Candle => ({ t: 0, o, h, l, c, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true });
  const rising = Array.from({ length: 14 }, (_, i) => candle(100 + i, 101 + i, 99 + i, 101 + i));
  const falling = rising.map((c) => candle(200 - c.o, 200 - c.l, 200 - c.h, 200 - c.c));
  const side = (id: keyof typeof HINT_SIDES, payload: Record<string, string | number>, candles = rising) => HINT_SIDES[id].side(payload, { candles });
  expect([side("H04", { side: "long" }), side("H04", { side: "short" })]).toEqual(["short", "long"]);
  expect([side("H08", { from: 130, to: 131 }), side("H08", { from: 80, to: 81 })]).toEqual(["short", "long"]);
  expect([side("H09", { side: "long" }), side("H10", {})]).toEqual(["long", "short"]);
  expect([side("H12", {}), side("H12", {}, falling)]).toEqual(["long", "short"]);
  expect([side("H14", { crowd: "long" }), side("H14", { crowd: "short" })]).toEqual(["short", "long"]);
  expect([side("H15", { side: "short" }), side("H20", { side: "long" }), side("H22", { side: "short" })]).toEqual(["short", "long", "short"]);
  expect([side("H17", {}), side("H17", {}, falling)]).toEqual(["long", "short"]);
  expect([side("H21", { zone: "R" }), side("H21", { zone: "S" })]).toEqual(["short", "long"]);
  expect([side("H26", { band: "upper" }), side("H26", { band: "lower" })]).toEqual(["short", "long"]);
});

test("the Hints of the PRD that history cannot raise are left out", () => {
  const without = HINT_RULE_IDS.filter((id) => !isHistoryHint(id));
  expect(without).toEqual(expect.arrayContaining(["H06", "H07", "H11", "H13", "H16", "H18", "H19", "H29", "H30", "H31", "H32"]));
  expect(isHistoryHint("H21") && isHistoryHint("H22")).toBe(true);
});

test.each([
  [[86_412.1, 86_400, 86_390.3], 0.1],
  [[0.0070421, 0.007, 0.0071], 0.0000001],
  [[1.25, 1.5, 2], 0.25],
  [[125, 130, 5], 5],
  [[100], 100],
])("the tick is read from the prices: %j → %d", (prices, tick) => {
  const o = Float64Array.from(prices);
  expect(tickOf({ o, h: o, l: o, c: o })).toBe(tick);
});
