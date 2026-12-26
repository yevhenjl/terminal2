import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { migrate } from "@/lib/db/migrate";
import type { Candle } from "@/lib/types";
import { PumpCandleStore } from "./candle-store";
import { btcTie, findPumps } from "./detect";
import type { PumpRow } from "./events";
import { pumpForecast, pumpState } from "./forecast";
import { orderPumps, pumpRow } from "./list";
import { PumpService, type PumpServiceOptions } from "./pump-service";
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

test("the next pump begins only after half of the rise was given back", () => {
  const twice = (i: number) => (i < 150 ? bump(100, 150)(i) : bump(200, 160)(i));
  expect(findPumps(series(400, twice), flat(400), 1).map((p) => p.peak)).toEqual([110, 210]);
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

function service(now: () => number, over: Partial<PumpServiceOptions> = {}) {
  const calls: [string, number, number][] = [];
  const s = store();
  const options: PumpServiceOptions = {
    store: () => s, now, enabled: true, wait: async () => {}, log: { info: () => {}, warn: () => {} },
    listed: async () => [{ symbol: "AUSDT", onboardDate: T0 }, { symbol: "BTCUSDT", onboardDate: T0 }],
    loadHours: async (symbol, start, limit) => {
      calls.push([symbol, start, limit]);
      return Array.from({ length: limit }, (_, i) => start + i * HOUR_MS).filter((t) => t <= now())
        .map((t) => candle(t, symbol === "BTCUSDT" ? 100 : bump(200 + 200 * Math.min(2, Math.max(0, Math.floor(((t - T0) / HOUR_MS - 200) / 200))), 160)((t - T0) / HOUR_MS), t + HOUR_MS <= now()));
    },
    ...over,
  };
  return { service: new PumpService(options), calls };
}

test("the first round loads the history page by page, the next one only the new hours", async () => {
  let now = T0 + 2000 * HOUR_MS + 60_000;
  const { service: pumps, calls } = service(() => now);
  await pumps.refresh();
  expect(calls).toEqual([["BTCUSDT", T0, 1500], ["BTCUSDT", T0 + 1500 * HOUR_MS, 500], ["AUSDT", T0, 1500], ["AUSDT", T0 + 1500 * HOUR_MS, 500]]);
  expect(pumps.get()).toMatchObject({ ts: T0 + 2000 * HOUR_MS, loaded: 2, total: 2, rows: [{ symbol: "AUSDT", pumps: 3 }] });
  calls.length = 0;
  now += HOUR_MS;
  await pumps.refresh();
  expect(calls).toEqual([["BTCUSDT", T0 + 2000 * HOUR_MS, 1], ["AUSDT", T0 + 2000 * HOUR_MS, 1]]);
  expect(pumps.get().ts).toBe(T0 + 2001 * HOUR_MS);
});

test("a coin whose candles do not load does not stop the others and is tried again", async () => {
  let down = true;
  const base = service(() => T0 + 1000 * HOUR_MS);
  const loadHours = (base.service as unknown as { options: PumpServiceOptions }).options.loadHours;
  const { service: pumps } = service(() => T0 + 1000 * HOUR_MS, {
    loadHours: async (symbol, ...rest) => { if (down && symbol === "AUSDT") throw new Error("503"); return loadHours(symbol, ...rest); },
  });
  await pumps.refresh();
  expect(pumps.get()).toMatchObject({ loaded: 1, total: 2, rows: [] });
  down = false;
  await pumps.refresh();
  expect(pumps.get()).toMatchObject({ loaded: 2, rows: [{ symbol: "AUSDT" }] });
});
