import { describe, expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { turnoverBetween, usualHour, WakingCoins, type HourlyTurnover, type WakingMarket } from "./waking";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Math.floor(1_800_000_000_000 / DAY) * DAY + 12 * HOUR; // noon UTC
const T0 = NOW - 8 * DAY;

/** Every hour traded `usual`, but the ones given by how many hours ago they began. */
const hourly = (usual: number, over: Record<number, number> = {}): HourlyTurnover => {
  const q = Array.from({ length: 8 * 24 }, () => usual);
  for (const [ago, x] of Object.entries(over)) q[8 * 24 - Number(ago)] = x;
  return { t0: T0, q };
};
const market = (symbol: string, quoteVolume24h: number, over: Partial<WakingMarket> = {}): WakingMarket => ({
  symbol, high24h: 110, low24h: 100, change24hPct: 5, quoteVolume24h, ...over,
});

test("the usual hour is the median of the last week, and unknown for a coin with less than 6 days", () => {
  expect(usualHour(hourly(50_000, { 1: 9e6, 2: 9e6 }), NOW)).toBe(50_000);
  const short = { t0: NOW - 143 * HOUR, q: Array.from({ length: 143 }, () => 1000) };
  expect(usualHour(short, NOW)).toBeNull();
  expect(usualHour({ t0: NOW - 144 * HOUR, q: [...short.q, 1000] }, NOW)).toBe(1000);
  // hours without a trade are no hours of its usual turnover
  expect(usualHour({ t0: T0, q: Array.from({ length: 192 }, (_, i) => (i % 2 ? 1000 : 0)) }, NOW)).toBeNull();
});

test("turnover between two moments takes parts of the hours at both ends", () => {
  const h = hourly(60, { 2: 600 });
  expect(turnoverBetween(h, NOW - 2 * HOUR, NOW - HOUR)).toBeCloseTo(600);
  expect(turnoverBetween(h, NOW - 90 * MIN, NOW - 30 * MIN)).toBeCloseTo(300 + 30);
  expect(turnoverBetween(h, T0 - HOUR, T0)).toBe(0);
});

describe("WakingCoins", () => {
  /** A coin whose 24h turnover was `before` for the last hour. */
  function setup(coins: Record<string, HourlyTurnover | null>, before: Record<string, number>, strong: string[] = []) {
    const waking = new WakingCoins((symbol) => coins[symbol] ?? null);
    for (const [symbol, v] of Object.entries(before)) for (let m = 60; m >= 0; m--) waking.sample(symbol, NOW - m * MIN, v);
    const pumps = (symbol: string) => (strong.includes(symbol) ? { pumps: 26, strong: true } : null);
    const step = (markets: WakingMarket[], ts = NOW) => waking.step(markets, ts, { oiChange: () => 1.5, pumps });
    return { waking, step };
  }

  test("the last hour: the growth of the 24 h plus the hour of yesterday that left them", () => {
    // yesterday's hour was a busy one: 400K left the window, so 24 h that stand still mean 400K now
    const { waking, step } = setup({ AUSDT: hourly(10_000, { 25: 400_000 }) }, { AUSDT: 5e6 });
    expect(waking.hourTurnover("AUSDT", NOW, 5e6)).toBeNull(); // the hours are not read yet
    step([market("AUSDT", 5e6)]);
    expect(waking.hourTurnover("AUSDT", NOW, 5e6)).toBeCloseTo(400_000);
    expect(waking.hourTurnover("AUSDT", NOW, 5.1e6)).toBeCloseTo(500_000);
    expect(waking.hourTurnover("AUSDT", NOW, 4e6)).toBe(0);
  });

  test("lists coins from 10 usual hours and 300K, with less than 25% of range, the most unusual first", () => {
    const coins = { TENUSDT: hourly(50_000), WILDUSDT: hourly(50_000), NINEUSDT: hourly(50_000), DUSTUSDT: hourly(1000), FARUSDT: hourly(50_000), NEWUSDT: null };
    const { step } = setup(coins, Object.fromEntries(Object.keys(coins).map((s) => [s, 1e6])));
    const grown = (usual: number, times: number) => 1e6 + usual * (times - 1); // one usual hour left the 24 h
    const { event } = step([
      market("TENUSDT", grown(50_000, 10)), market("WILDUSDT", grown(50_000, 40)), market("NINEUSDT", grown(50_000, 9.9)),
      market("DUSTUSDT", grown(1000, 200)), market("FARUSDT", grown(50_000, 40), { high24h: 125 }), market("NEWUSDT", 9e6),
    ]);
    expect(event.rows.map((r) => [r.symbol, Math.round(r.times)])).toEqual([["WILDUSDT", 40], ["TENUSDT", 10]]);
    expect(event.rows[0]).toEqual({
      symbol: "WILDUSDT", times: expect.closeTo(40, 6), hourTurnover: expect.closeTo(2e6, 3), rangePct: expect.closeTo(10, 6), change24hPct: 5, oiChg15mPct: 1.5, pumps: null, strong: false, since: NOW,
    });
  });

  test("a coin stays down to 7 usual hours with the time it came, and comes anew after it left", () => {
    const { step } = setup({ AUSDT: hourly(50_000) }, { AUSDT: 1e6 });
    const at = (times: number, sec: number) => step([market("AUSDT", 1e6 + 50_000 * (times - 1))], NOW + sec * 1000).event.rows.map((r) => r.since);
    expect(at(9, 0)).toEqual([]);
    expect(at(11, 5)).toEqual([NOW + 5000]);
    expect(at(7.5, 10)).toEqual([NOW + 5000]);
    expect(at(6.9, 15)).toEqual([]);
    expect(at(7.5, 20)).toEqual([]);
    expect(at(12, 25)).toEqual([NOW + 25_000]);
  });

  test("the chat is told from 20 usual hours, once a coin in 24 h, and not of what was awake before the server looked", () => {
    const { step } = setup({ AUSDT: hourly(50_000), OLDUSDT: hourly(50_000) }, { AUSDT: 1e6, OLDUSDT: 1e6 });
    const woke = (a: number, old: number, sec: number) =>
      step([market("AUSDT", 1e6 + 50_000 * (a - 1)), market("OLDUSDT", 1e6 + 50_000 * (old - 1))], NOW + sec * 1000).woke.map((r) => r.symbol);
    expect(woke(12, 30, 0)).toEqual([]);
    expect(woke(19.9, 40, 5)).toEqual([]);
    expect(woke(20.1, 40, 10)).toEqual(["AUSDT"]);
    expect(woke(5, 5, 15)).toEqual([]);
    expect(woke(30, 30, 20)).toEqual([]);
  });

  test("a coin of the first group of «Пампы» stands above the others and is told of as soon as it is listed", () => {
    const { step } = setup({ PUMPUSDT: hourly(50_000), WILDUSDT: hourly(50_000) }, { PUMPUSDT: 1e6, WILDUSDT: 1e6 }, ["PUMPUSDT"]);
    const at = (times: number, sec: number) => step([market("WILDUSDT", 1e6 + 50_000 * (times + 4)), market("PUMPUSDT", 1e6 + 50_000 * (times - 1))], NOW + sec * 1000);
    expect(at(1, 0).event.rows).toEqual([]);
    const { event, woke } = at(10, 5);
    expect(event.rows.map((r) => [r.symbol, r.pumps, r.strong])).toEqual([["PUMPUSDT", 26, true], ["WILDUSDT", null, false]]);
    expect(woke.map((r) => r.symbol)).toEqual(["PUMPUSDT"]);
  });

  test("when the whole market wakes at once the list is cut to 30", () => {
    const names = Array.from({ length: 40 }, (_, i) => `C${i}USDT`);
    const { step } = setup(Object.fromEntries(names.map((s) => [s, hourly(50_000)])), Object.fromEntries(names.map((s) => [s, 1e6])));
    expect(step(names.map((s) => market(s, 1e6 + 50_000 * 29))).event.rows).toHaveLength(30);
  });

  test("after a start the 1m candles stand in for the hour that was not watched, and go on into the live samples", () => {
    const waking = new WakingCoins(() => hourly(60_000));
    const candles = Array.from({ length: 61 }, (_, i): Candle => ({
      t: NOW - (60 - i) * MIN, o: 1, h: 1, l: 1, c: 1, v: 0, qv: i === 60 ? 0 : 20_000, takerBuyQv: 0, trades: 0, closed: i < 60,
    }));
    waking.backfill("AUSDT", candles, NOW, 3e6);
    expect(waking.hourTurnover("AUSDT", NOW, 3e6)).toBeCloseTo(60 * 20_000);
    // half an hour later 900K more were traded, and half a usual hour left the 24 h
    const later = NOW + 30 * MIN;
    expect(waking.hourTurnover("AUSDT", later, 3e6 + 900_000 - 30_000)).toBeCloseTo(30 * 20_000 + 900_000);
  });

  test("the usual hours are read a few coins at a step, and again after a while", () => {
    const asked: string[] = [];
    const waking = new WakingCoins((symbol) => { asked.push(symbol); return hourly(1000); });
    const markets = Array.from({ length: 100 }, (_, i) => market(`C${i}USDT`, 1e6));
    const none = { oiChange: () => null, pumps: () => null };
    waking.step(markets, NOW, none);
    expect(asked).toHaveLength(60);
    waking.step(markets, NOW + 5000, none);
    expect(new Set(asked).size).toBe(100);
    waking.step(markets, NOW + 10_000, none);
    expect(asked).toHaveLength(100);
    waking.step(markets, NOW + 10 * MIN, none);
    expect(asked).toHaveLength(160);
  });
});
