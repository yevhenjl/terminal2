import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import { migrate } from "@/lib/db/migrate";
import type { Candle } from "@/lib/types";
import { PumpCandleStore } from "./candle-store";
import { btcTie, findPumps } from "./detect";
import type { PumpRow } from "./events";
import { pumpForecast, pumpState, type PumpFeatures } from "./forecast";
import reference from "./forecast-reference.json";
import { orderPumps, pumpRow } from "./list";
import { LoadPaused, PumpService, type PumpServiceOptions } from "./pump-service";
import { DAY_MS, emptySeries, HOUR_MS, joinHours, type HourSeries } from "./series";

const T0 = 20_000 * DAY_MS;

/** Hourly candles whose closes are `price(hour)`, 1M turnover each. */
function series(hours: number, price: (i: number) => number, q = 1_000_000): HourSeries {
  const s = emptySeries(T0, hours);
  for (let i = 0; i < hours; i++) {
    s.o[i] = s.h[i] = s.l[i] = s.c[i] = price(i);
    s.q[i] = q;
  }
  return s;
}
const flat = (hours: number) => series(hours, () => 100);
/** 100, then up to `top` in 10 hours from `at`, and back to 100 in 10 more. */
const bump = (at: number, top: number) => (i: number) => {
  const k = i - at;
  return k <= 0 || k >= 20 ? 100 : 100 + (top - 100) * (k <= 10 ? k / 10 : (20 - k) / 10);
};

test("a rise of 30% within 48 hours is one pump, from its low to its high", () => {
  const [pump, ...rest] = findPumps(series(300, bump(100, 150)), flat(300), 1);
  expect(rest).toEqual([]);
  expect(pump).toMatchObject({ hit: 106, peak: 110 });
  expect(pump.risePct).toBeCloseTo(50);
});

test("not a pump: below 30%, slower than 48 hours, thin trade, or a rise BTC made too", () => {
  expect(findPumps(series(300, bump(100, 129)), flat(300), 1)).toEqual([]);
  expect(findPumps(series(300, (i) => 100 * 1.003 ** i), flat(300), 1)).toEqual([]);
  expect(findPumps(series(300, bump(100, 150), 100_000), flat(300), 1)).toEqual([]);
  expect(findPumps(series(300, bump(100, 150)), series(300, bump(100, 140)), 1)).toEqual([]);
});

/** Straight lines between [hour, price] points, flat after the last. */
const path = (...points: [number, number][]) => (i: number) => {
  const k = points.findIndex(([hour]) => hour > i);
  if (k < 0) return points[points.length - 1][1];
  if (k === 0) return points[0][1];
  const [[h0, p0], [h1, p1]] = [points[k - 1], points[k]];
  return p0 + ((p1 - p0) * (i - h0)) / (h1 - h0);
};
const peaks = (...points: [number, number][]) => findPumps(series(500, path([0, 100], [100, 100], ...points)), flat(500), 1).map((p) => p.peak);

test("a pump is over once half of the rise is given back: what follows is a new one, before that it is the same", () => {
  expect(peaks([110, 150], [120, 120], [130, 165])).toEqual([110, 130]);
  expect(peaks([110, 150], [120, 130], [130, 178])).toEqual([130]);
});

test("a pump is over after 72 hours without a new high", () => {
  expect(peaks([110, 150], [112, 140], [190, 140], [200, 190])).toEqual([110, 200]);
  expect(peaks([110, 150], [112, 140], [160, 140], [170, 190])).toEqual([170]);
});

test("the tie to BTC is read from daily closes and needs 21 days", () => {
  const btc = series(40 * 24, (i) => 100 * (1 + 0.05 * Math.sin(Math.floor(i / 24))));
  const double = series(40 * 24, (i) => 100 * (btc.c[i] / 100) ** 2);
  expect(btcTie(double, btc).beta).toBeCloseTo(2);
  expect(btcTie(double, btc).corr).toBeCloseTo(1);
  expect(btcTie(series(20 * 24, () => 1), flat(20 * 24))).toEqual({ beta: null, corr: null });
});

test("hours join into closed candles of 4 hours; an open one and empty hours are left out", () => {
  const s = series(10, (i) => i + 1);
  s.c[5] = NaN;
  expect(joinHours(s, 4 * HOUR_MS, T0 + 10 * HOUR_MS)).toMatchObject([
    { t: T0, o: 1, h: 4, l: 1, c: 4, qv: 4_000_000 }, { t: T0 + 4 * HOUR_MS, o: 5, h: 8, l: 5, c: 8, qv: 3_000_000 },
  ]);
});

test("the forecast is a share between 0 and 1, higher for a coin in motion; a young or untraded coin has none", () => {
  const wild = series(100 * 24, (i) => bump(2300, 160)(i) * (1 + 0.03 * Math.sin(i)));
  const quiet = series(100 * 24, (i) => 100 + Math.sin(i));
  const [a, b] = [wild, quiet].map((s) => pumpForecast(pumpState(s, findPumps(s, flat(100 * 24), 1)))!);
  expect(a.pumpShare).toBeGreaterThan(b.pumpShare);
  for (const x of [a.pumpShare, a.dumpShare, b.pumpShare, b.dumpShare]) expect(x > 0 && x < 1).toBe(true);
  expect(pumpForecast(pumpState(flat(30 * 24), []))).toBeNull();
  expect(pumpForecast(pumpState(series(100 * 24, () => 100, 1000), []))).toBeNull();
});

test("the shares are those of the study for the same features", () => {
  const rows = Object.values(reference) as { calm: boolean; pump: number[]; dump: number[]; features: PumpFeatures }[];
  for (const { calm, pump, dump, features } of rows) {
    const forecast = pumpForecast({ features, calm, eligible: true, ret7: 0, quoteVolume24h: 0 })!;
    expect(forecast.score).toBeCloseTo(pump[0], 4);
    expect(forecast.pumpShare).toBeCloseTo(pump[1], 3);
    expect(forecast.dumpShare).toBeCloseTo(dump[1], 3);
  }
  expect(new Set(rows.map((r) => r.calm)).size).toBe(2);
});

test("every feature of a coin, from candles whose numbers are known", () => {
  const n = 2200;
  const s = series(n, () => 100);
  const t = n - 1;
  const put = (back: number, price: number) => { s.c[t - back] = s.h[t - back] = s.l[t - back] = price; };
  put(0, 150);
  put(72, 120);
  put(168, 90);
  put(336, 200); // its close is where the 14 days begin, its high is just outside them
  s.h[t - 10] = 160;
  s.l[t - 5] = 80;
  s.h[t - 300] = 180;
  s.h[t - 2159] = 250;
  s.l[t - 2160] = 1; // 90 days and an hour ago
  for (let i = t - 167; i <= t; i++) s.q[i] = 3_000_000;
  const { features: f, ret7, quoteVolume24h, calm } = pumpState(s, [{ start: 0, hit: t - 240, peak: 0, risePct: 50 }, { start: 0, hit: 0, peak: 0, risePct: 50 }]);
  expect(f).toMatchObject({
    range24: expect.closeTo(Math.log(160 / 80)), ret3: expect.closeTo(Math.log(150 / 120)), ret14: expect.closeTo(Math.log(150 / 200)),
    dd14: expect.closeTo(Math.log(150 / 180)), quiet14: expect.closeTo(-Math.log(200 / 150)), pos90: expect.closeTo((150 - 80) / (250 - 80)),
    turn: expect.closeTo(Math.log(72_000_001)), futDrift: expect.closeTo(Math.log(3)), pumps90: expect.closeTo(Math.log(2)), since: 10, lowT: 0,
  });
  // the moves of an hour in the last 7 days: to 120 and back, to 150, back from 90 (the way down to it is an hour too early)
  const moves = [Math.log(1.2), -Math.log(1.2), Math.log(1.5), Math.log(100 / 90)];
  const deviation = (xs: number[], hours: number) => Math.sqrt(xs.reduce((a, x) => a + x * x, 0) / hours - (xs.reduce((a, x) => a + x, 0) / hours) ** 2);
  expect(f.vol7).toBeCloseTo(Math.log(deviation(moves, 168)));
  expect(f.vol30).toBeCloseTo(Math.log(deviation([...moves, -Math.log(100 / 90), Math.log(2), -Math.log(2)], 720)));
  expect([ret7, quoteVolume24h, calm]).toEqual([expect.closeTo(Math.log(150 / 90)), 72_000_000, false]);
});

test("volume growth needs the 7 days and the 30 before them", () => {
  const pumping = (hours: number) => series(hours, (i) => bump(100 + 200 * Math.min(2, Math.floor(Math.max(0, i - 100) / 200)), 160)(i));
  expect(pumpRow("AUSDT", pumping(36 * 24), flat(36 * 24))?.row.volumeGrowth).toBeNull();
  expect(pumpRow("AUSDT", pumping(37 * 24), flat(37 * 24))?.row.volumeGrowth).toBeCloseTo(1);
});

test("a coin is listed from 3 pumps on; a last hour without a trade keeps the price before it", () => {
  const hours = 60 * 24;
  const times = (n: number) => series(hours, (i) => bump(200 + 200 * Math.min(n - 1, Math.max(0, Math.floor((i - 200) / 200))), 160)(i));
  expect(pumpRow("AUSDT", times(2), flat(hours))).toBeNull();
  const coin = times(3);
  coin.c[hours - 1] = NaN;
  const ranked = pumpRow("AUSDT", coin, flat(hours));
  expect(ranked?.row).toMatchObject({ symbol: "AUSDT", pumps: 3, bigPumps: 3, price: 100, corr: null, strong: false });
});

test("strong and independent coins come first, each group by the share of pumps, no forecast last", () => {
  const row = (symbol: string, strong: boolean, pumpShare: number | null, score = 0) => ({ score, row: { symbol, strong, pumpShare } as PumpRow });
  expect(orderPumps([
    row("A", false, 0.5), row("B", true, 0.1), row("C", true, null, -Infinity), row("D", true, 0.4, 1), row("E", true, 0.4, 2), row("F", false, 0.1),
  ]).map((r) => r.symbol)).toEqual(["E", "D", "B", "C", "A", "F"]);
});

const candle = (t: number, c = 100, closed = true): Candle => ({ t, o: c, h: c, l: c, c, v: 1, qv: 1_000_000, takerBuyQv: 0, trades: 1, closed });
function store() {
  const db = new Database(":memory:");
  migrate(db);
  return new PumpCandleStore(db);
}

test("stored hours come back on their grid, a later write fills the same day", () => {
  const s = store();
  s.write("AUSDT", [candle(T0 + HOUR_MS, 1.5), candle(T0 + 25 * HOUR_MS, 2.5), candle(T0 + 26 * HOUR_MS, 9, false)]);
  s.write("AUSDT", [candle(T0 + 2 * HOUR_MS, 1.75)]);
  const read = s.read("AUSDT", T0, 48);
  expect([read.c[0], read.c[1], read.c[2], read.c[25], read.c[26]]).toEqual([NaN, 1.5, 1.75, 2.5, NaN]);
  expect(s.lastTime("AUSDT")).toBe(T0 + 25 * HOUR_MS);
  expect(s.lastTime("BUSDT")).toBeNull();
  s.prune(T0 + DAY_MS);
  expect(s.read("AUSDT", T0, 48).c[1]).toBeNaN();
});

const listing = (...symbols: string[]) => symbols.map((symbol) => ({ symbol, onboardDate: T0 }));

/** A service over one database; `fail` may throw instead of the candles of a coin. */
function setup(hour: number, symbols = ["AUSDT", "BTCUSDT"]) {
  const calls: [string, number, number][] = [];
  const s = store();
  const clock = { now: T0 + hour * HOUR_MS + 60_000 };
  const pumping = (i: number) => bump(200 + 200 * Math.min(2, Math.max(0, Math.floor((i - 200) / 200))), 160)(i);
  const fail = vi.fn<(symbol: string) => void>();
  const options: PumpServiceOptions = {
    store: () => s, now: () => clock.now, enabled: true, wait: async () => {}, log: { info: () => {}, warn: () => {} },
    listed: async () => listing(...symbols),
    loadHours: async (symbol, start, limit) => {
      calls.push([symbol, (start - T0) / HOUR_MS, limit]);
      fail(symbol);
      return Array.from({ length: limit }, (_, i) => start + i * HOUR_MS).filter((t) => t <= clock.now)
        .map((t) => candle(t, symbol === "BTCUSDT" ? 100 : pumping((t - T0) / HOUR_MS), t + HOUR_MS <= clock.now));
    },
  };
  return { calls, clock, fail, options, make: (over: Partial<PumpServiceOptions> = {}) => new PumpService({ ...options, ...over }) };
}

test("the first round loads the history page by page, the next one only the new hours", async () => {
  const { make, calls, clock } = setup(2000);
  const pumps = make();
  expect(await pumps.refresh()).toBeNull();
  expect(calls).toEqual([["BTCUSDT", 0, 1500], ["BTCUSDT", 1500, 500], ["AUSDT", 0, 1500], ["AUSDT", 1500, 500]]);
  expect(pumps.get()).toMatchObject({ ts: T0 + 2000 * HOUR_MS, loaded: 2, total: 2, rows: [{ symbol: "AUSDT", pumps: 3 }] });
  calls.length = 0;
  clock.now += HOUR_MS;
  await pumps.refresh();
  expect(calls).toEqual([["BTCUSDT", 2000, 1], ["AUSDT", 2000, 1]]);
  expect(pumps.get().ts).toBe(T0 + 2001 * HOUR_MS);
});

test("after days off a restart loads just the gap", async () => {
  const { make, calls, clock } = setup(1000);
  await make().refresh();
  calls.length = 0;
  clock.now += 70 * HOUR_MS;
  const pumps = make();
  await pumps.refresh();
  expect(calls).toEqual([["BTCUSDT", 1000, 70], ["AUSDT", 1000, 70]]);
  expect(pumps.get().ts).toBe(T0 + 1070 * HOUR_MS);
});

test("without a network the stored list is shown, and the round is tried again soon", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { make } = setup(1000);
    await make().refresh();
    const listed = vi.fn(async () => { throw new Error("offline"); });
    const pumps = make({ listed });
    pumps.start();
    await vi.advanceTimersByTimeAsync(21_000);
    expect(pumps.get().rows).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(121_000);
    expect(listed).toHaveBeenCalledTimes(2);
    pumps.stop();
    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(listed).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("when Binance asks to wait the round ends there and goes on from the same coin", async () => {
  const { make, calls, fail } = setup(1000, ["BTCUSDT", "AUSDT", "BUSDT", "CUSDT"]);
  fail.mockImplementation((symbol) => { if (symbol === "BUSDT") throw new LoadPaused(300); });
  const pumps = make();
  expect(await pumps.refresh()).toBe(300);
  expect(calls.map(([symbol]) => symbol)).toEqual(["BTCUSDT", "AUSDT", "BUSDT"]);
  expect(pumps.get()).toMatchObject({ loaded: 2, total: 4 });
  fail.mockReset();
  calls.length = 0;
  expect(await pumps.refresh()).toBeNull();
  expect(calls.map(([symbol]) => symbol)).toEqual(["BUSDT", "CUSDT"]);
  expect(pumps.get().rows).toHaveLength(3);
});

test("one coin that fails does not stop the others; three in a row end the round", async () => {
  const symbols = ["BTCUSDT", "AUSDT", "BUSDT", "CUSDT", "DUSDT", "EUSDT"];
  const one = setup(1000, symbols);
  one.fail.mockImplementation((symbol) => { if (symbol === "AUSDT") throw new Error("400"); });
  expect(await one.make().refresh()).toBeNull();
  expect(one.calls).toHaveLength(6);
  const all = setup(1000, symbols);
  all.fail.mockImplementation((symbol) => { if (symbol !== "BTCUSDT") throw new Error("unreachable"); });
  expect(await all.make().refresh()).toBe(120);
  expect(all.calls).toHaveLength(4);
});

test("a coin without the newest hour is left out instead of shown with old numbers", async () => {
  const symbols = ["BTCUSDT", ...Array.from({ length: 12 }, (_, i) => `C${i}USDT`)];
  const { make, clock, fail } = setup(1000, symbols);
  const pumps = make();
  await pumps.refresh();
  expect(pumps.get().rows).toHaveLength(12);
  clock.now += HOUR_MS;
  fail.mockImplementation((symbol) => { if (symbol === "C3USDT") throw new Error("400"); });
  await pumps.refresh();
  expect(pumps.get().ts).toBe(T0 + 1001 * HOUR_MS);
  expect(pumps.get().rows.map((r) => r.symbol)).not.toContain("C3USDT");
  expect(pumps.get().rows).toHaveLength(11);
  expect(pumps.get().leftOut).toBe(1);
});

test("a round that breaks off keeps the whole list of the hour before, not the few new coins", async () => {
  const { make, clock, fail } = setup(1000, ["BTCUSDT", ...Array.from({ length: 12 }, (_, i) => `C${i}USDT`)]);
  const pumps = make();
  await pumps.refresh();
  clock.now += HOUR_MS;
  fail.mockImplementation((symbol) => { if (symbol === "C2USDT") throw new LoadPaused(60); });
  expect(await pumps.refresh()).toBe(120);
  expect(pumps.get().ts).toBe(T0 + 1000 * HOUR_MS);
  expect(pumps.get().rows).toHaveLength(12);
});

test("coins that always fail go last and do not hold up the others", async () => {
  const { make, fail } = setup(1000, ["BTCUSDT", "XUSDT", "YUSDT", "ZUSDT", "AUSDT", "BUSDT"]);
  fail.mockImplementation((symbol) => { if (/^[XYZ]/.test(symbol)) throw new Error("400"); });
  const onRefreshed = vi.fn();
  const pumps = make({ onRefreshed });
  expect(await pumps.refresh()).toBe(120);
  expect(await pumps.refresh()).toBeNull();
  expect(pumps.get().rows.map((r) => r.symbol)).toEqual(["AUSDT", "BUSDT"]);
  expect(onRefreshed).toHaveBeenCalledTimes(1);
  expect(await pumps.refresh()).toBeNull();
});

test("delisted coins do not decide the hour of the first list, and are forgotten after a year", async () => {
  const live = Array.from({ length: 10 }, (_, i) => `C${i}USDT`);
  const gone = ["G0USDT", "G1USDT", "G2USDT", "G3USDT"];
  const { make, clock, options } = setup(1000, ["BTCUSDT", ...live, ...gone]);
  await make().refresh();
  clock.now += 400 * HOUR_MS;
  await make({ listed: async () => listing("BTCUSDT", ...live) }).refresh();
  const offline = make({ listed: async () => { throw new Error("offline"); } });
  await expect(offline.refresh()).rejects.toThrow("offline");
  expect(offline.get()).toMatchObject({ ts: T0 + 1400 * HOUR_MS, leftOut: 0 });
  expect(offline.get().rows.map((r) => r.symbol).sort()).toEqual(live);
  options.store().prune(T0 + 1100 * HOUR_MS);
  expect((options.store() as PumpCandleStore).symbols()).toHaveLength(11);
});

test("two rounds never overlap, and a disabled service asks for nothing", async () => {
  const { make, calls } = setup(1000);
  const pumps = make();
  await Promise.all([pumps.refresh(), pumps.refresh()]);
  expect(calls).toHaveLength(2);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const listed = vi.fn(async () => listing("BTCUSDT"));
    make({ enabled: false, listed }).start();
    await vi.advanceTimersByTimeAsync(2 * HOUR_MS);
    expect(listed).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
