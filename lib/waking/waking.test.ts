import { describe, expect, test, vi } from "vitest";
import type { Candle } from "@/lib/types";
import { turnoverBetween, usualHour, WakingCoins, type DayTurnover, type HourlyTurnover, type WakingLookups, type WakingMarket, type WakingSources } from "./waking";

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
/** A 24h turnover as of `asOf`. */
const day = (quoteVolume24h: number, asOf: number): DayTurnover => ({ quoteVolume24h, asOf });
const market = (symbol: string, quoteVolume24h: number, over: Partial<WakingMarket> = {}): WakingMarket => ({
  symbol, last: 105, high24h: 110, low24h: 100, change24hPct: 5, quoteVolume24h, asOf: NOW, live: true, ...over,
});
/** The same coins, all of them traded just now. */
const renewed = (markets: WakingMarket[], ts: number) => markets.map((m) => ({ ...m, asOf: ts }));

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

const minuteCandle = (t: number, qv: number): Candle => ({ t, o: 1, h: 1, l: 1, c: 1, v: 0, qv, takerBuyQv: 0, trades: 0, closed: true });

describe("WakingCoins", () => {
  const settled = () => new Promise((resolve) => setTimeout(resolve));

  /** Coins whose 24h turnover was `before` for the last hour. */
  function setup(coins: Record<string, HourlyTurnover | null>, before: Record<string, number>, over: Partial<WakingSources> = {}, strong: string[] = []) {
    let now = { ts: NOW, volumes: before };
    const waking = new WakingCoins({
      hourly: (symbol) => coins[symbol] ?? null, now: (symbol) => ({ ts: now.ts, ...day(now.volumes[symbol], now.ts) }), ...over,
    });
    for (const [symbol, v] of Object.entries(before)) for (let m = 60; m >= 0; m--) waking.sample(symbol, NOW - m * MIN, day(v, NOW - m * MIN));
    const lookups = { oiChange: () => 1.5, pumps: (symbol: string) => (strong.includes(symbol) ? { pumps: 26, strong: true } : null) };
    const step = (markets: WakingMarket[], ts = NOW, over: Partial<WakingLookups> = {}) => {
      now = { ts, volumes: Object.fromEntries(markets.map((m) => [m.symbol, m.quoteVolume24h])) };
      return waking.step(renewed(markets, ts), ts, { ...lookups, ...over });
    };
    return { waking, step };
  }
  const grown = (times: number, usual = 50_000) => 1e6 + usual * (times - 1); // one usual hour of yesterday left the 24 h

  test("the last hour: the growth of the 24 h plus the hour of yesterday that left them", () => {
    const { waking, step } = setup({ AUSDT: hourly(10_000, { 25: 19_000 }) }, { AUSDT: 5e6 });
    expect(waking.hourTurnover("AUSDT", NOW, day(5e6, NOW))).toBeNull(); // the hours are not read yet
    step([market("AUSDT", 5e6)]);
    expect(waking.hourTurnover("AUSDT", NOW, day(5e6, NOW))?.value).toBeCloseTo(19_000);
    expect(waking.hourTurnover("AUSDT", NOW, day(5.1e6, NOW))?.value).toBeCloseTo(119_000);
    expect(waking.hourTurnover("AUSDT", NOW, day(4e6, NOW))?.value).toBe(0);
  });

  test("a row tells how far the price went since the coin came into the list, and counts anew when it comes again", () => {
    const { step } = setup({ AUSDT: hourly(50_000) }, { AUSDT: 1e6 });
    const at = (last: number | null, ts: number, times = 20) => step([market("AUSDT", grown(times), { last })], ts).event.rows[0]?.sincePct;
    expect(at(100, NOW)).toBe(0);
    expect(at(103, NOW + 5000)).toBeCloseTo(3);
    expect(at(null, NOW + 10_000)).toBeNull();
    expect(at(103, NOW + 15_000, 2)).toBeUndefined(); // it left the list
    expect(at(110, NOW + 20_000)).toBe(0);
  });

  test("a burst of yesterday is no burst of today: its hour is asked for by the minute", async () => {
    // yesterday 1.5M were traded in the last 5 minutes of the hour that is leaving; today it is as quiet as ever
    const burst = Array.from({ length: 60 }, (_, i) => minuteCandle(NOW - 25 * HOUR + i * MIN, i < 55 ? 0 : 300_000));
    const minutes = vi.fn(async () => burst);
    const { waking, step } = setup({ AUSDT: hourly(50_000, { 25: 1.5e6 }) }, { AUSDT: 5e6 }, { minutes });
    const at = NOW - 10 * MIN; // 50 minutes of that hour have left, the burst has not
    for (let m = 60; m >= 0; m--) waking.sample("AUSDT", at - m * MIN, day(5e6, at - m * MIN));
    const now = [market("AUSDT", 5e6)];
    expect(step(now, at).event).toMatchObject({ rows: [], known: 0, total: 1 }); // spread evenly it would be ×25
    expect(minutes).toHaveBeenCalledWith("AUSDT", NOW - 25 * HOUR);
    await settled();
    expect(step(now, at + 5000).event).toMatchObject({ rows: [], known: 1 });
    expect(waking.hourTurnover("AUSDT", at + 5000, day(5e6, at + 5000))?.value).toBeLessThan(50_000);
    expect(minutes).toHaveBeenCalledTimes(1);
  });

  test("a coin that is awake is found also when yesterday's burst left early in the hour", async () => {
    const burst = Array.from({ length: 60 }, (_, i) => minuteCandle(NOW - 25 * HOUR + i * MIN, i < 5 ? 300_000 : 0));
    const { waking, step } = setup({ AUSDT: hourly(50_000, { 25: 1.5e6 }) }, { AUSDT: 5e6 }, { minutes: async () => burst });
    // 40 minutes of that hour are still to leave; the whole burst has, and 900K were traded today
    const at = NOW - 40 * MIN;
    for (let m = 60; m >= 0; m--) waking.sample("AUSDT", at - m * MIN, day(5e6, at - m * MIN));
    const awake = [market("AUSDT", 5e6 - 1.5e6 - 33_333 + 900_000)];
    step(awake, at);
    await settled();
    expect(step(awake, at).event.rows.map((r) => Math.round(r.times))).toEqual([18]);
  });

  test("minutes are not asked for when even the whole hour of yesterday could not make the coin awake, and again after a failure", async () => {
    const minutes = vi.fn(async () => { throw new Error("offline"); });
    const onError = vi.fn();
    const { step } = setup({ AUSDT: hourly(50_000, { 25: 1.5e6 }), BUSDT: hourly(50_000, { 25: 1.5e6 }) }, { AUSDT: 5e6, BUSDT: 5e6 }, { minutes, onError });
    const markets = [market("AUSDT", 3.6e6), market("BUSDT", 5e6)];
    step(markets, NOW);
    expect(minutes.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["BUSDT"]);
    await settled();
    expect(onError).toHaveBeenCalledTimes(1);
    step(markets, NOW + 30_000);
    expect(minutes).toHaveBeenCalledTimes(1);
    step(markets, NOW + MIN);
    expect(minutes).toHaveBeenCalledTimes(2);
  });

  test("lists coins from 10 usual hours and 300K, with less than 25% of range, the most unusual first", () => {
    const coins = { TENUSDT: hourly(50_000), WILDUSDT: hourly(50_000), NINEUSDT: hourly(50_000), DUSTUSDT: hourly(1000), FARUSDT: hourly(50_000), NEWUSDT: null };
    const { step } = setup(coins, Object.fromEntries(Object.keys(coins).map((s) => [s, 1e6])));
    const { event } = step([
      market("TENUSDT", grown(10)), market("WILDUSDT", grown(40)), market("NINEUSDT", grown(9.9)),
      market("DUSTUSDT", grown(200, 1000)), market("FARUSDT", grown(40), { high24h: 125 }), market("NEWUSDT", 9e6),
    ]);
    expect(event.rows.map((r) => [r.symbol, Math.round(r.times)])).toEqual([["WILDUSDT", 40], ["TENUSDT", 10]]);
    expect(event).toMatchObject({ known: 5, total: 6 });
    expect(event.rows[0]).toEqual({
      symbol: "WILDUSDT", times: expect.closeTo(40, 6), hourTurnover: expect.closeTo(2e6, 3), rangePct: expect.closeTo(10, 6), change24hPct: 5, oiChg15mPct: 1.5, pumps: null, strong: false, since: NOW, sincePct: 0,
    });
  });

  test("a coin stays down to 7 usual hours with the time it came, and comes anew after it left", () => {
    const { step } = setup({ AUSDT: hourly(50_000) }, { AUSDT: 1e6 });
    const at = (times: number, sec: number) => step([market("AUSDT", grown(times))], NOW + sec * 1000).event.rows.map((r) => r.since);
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
      step([market("AUSDT", grown(a)), market("OLDUSDT", grown(old))], NOW + sec * 1000).woke.map((r) => r.symbol);
    expect(woke(12, 30, 0)).toEqual([]);
    expect(woke(19.9, 40, 5)).toEqual([]);
    expect(woke(20.1, 40, 10)).toEqual(["AUSDT"]);
    expect(woke(5, 5, 15)).toEqual([]);
    expect(woke(30, 30, 20)).toEqual([]);
  });

  test("a coin of the first group of «Пампы» stands above the others and is told of as soon as it is listed", () => {
    const { step } = setup({ PUMPUSDT: hourly(50_000), WILDUSDT: hourly(50_000) }, { PUMPUSDT: 1e6, WILDUSDT: 1e6 }, {}, ["PUMPUSDT"]);
    const at = (times: number, sec: number) => step([market("WILDUSDT", grown(times + 5)), market("PUMPUSDT", grown(times))], NOW + sec * 1000);
    expect(at(1, 0).event.rows).toEqual([]);
    const { event, woke } = at(10, 5);
    expect(event.rows.map((r) => [r.symbol, r.pumps, r.strong])).toEqual([["PUMPUSDT", 26, true], ["WILDUSDT", null, false]]);
    expect(woke.map((r) => r.symbol)).toEqual(["PUMPUSDT"]);
  });

  test("a pump-prone coin awake before the start is not told of when the list of «Пампы» comes later than the first look", () => {
    const { step } = setup({ PUMPUSDT: hourly(50_000), LATEUSDT: hourly(50_000) }, { PUMPUSDT: 1e6, LATEUSDT: 1e6 }, {}, ["PUMPUSDT", "LATEUSDT"]);
    const at = (late: number, sec: number, over: Partial<WakingLookups> = {}) =>
      step([market("PUMPUSDT", grown(12)), market("LATEUSDT", grown(late))], NOW + sec * 1000, over).woke.map((r) => r.symbol);
    expect(at(1, 0, { pumps: () => undefined })).toEqual([]);
    expect(at(1, 30)).toEqual([]); // the list is here: PUMPUSDT is above its own threshold, but it was awake at the start
    expect(at(12, 35)).toEqual(["LATEUSDT"]);
    expect(at(12, 40)).toEqual([]);
  });

  test("nor when it was just below its threshold as that list came, and rises over it again", () => {
    const { step } = setup({ PUMPUSDT: hourly(50_000) }, { PUMPUSDT: 1e6 }, {}, ["PUMPUSDT"]);
    const woke = (times: number, sec: number, over: Partial<WakingLookups> = {}) => step([market("PUMPUSDT", grown(times))], NOW + sec * 1000, over).woke.map((r) => r.symbol);
    expect(woke(10.4, 0, { pumps: () => undefined })).toEqual([]);
    expect(woke(9.8, 30)).toEqual([]);
    expect(woke(10.1, 35)).toEqual([]);
    expect(woke(25, 40)).toEqual([]);
  });

  test("a coin awake at the start that turns out not to be on «Пампы» is told of when it reaches its own, higher threshold", () => {
    const { step } = setup({ AUSDT: hourly(50_000) }, { AUSDT: 1e6 });
    const woke = (times: number, sec: number, over: Partial<WakingLookups> = {}) => step([market("AUSDT", grown(times))], NOW + sec * 1000, over).woke.map((r) => r.symbol);
    expect(woke(11, 0, { pumps: () => undefined })).toEqual([]);
    expect(woke(12, 30)).toEqual([]);
    expect(woke(25, 35)).toEqual(["AUSDT"]);
  });

  test("when the whole market wakes at once the list is cut to 30", () => {
    const names = Array.from({ length: 40 }, (_, i) => `C${i}USDT`);
    const { step } = setup(Object.fromEntries(names.map((s) => [s, hourly(50_000)])), Object.fromEntries(names.map((s) => [s, 1e6])));
    expect(step(names.map((s) => market(s, grown(30)))).event.rows).toHaveLength(30);
  });

  test("after a start or a gap the 1m candles of the last hour stand in for the samples, and go on into the live ones", async () => {
    const last = (ts: number) => Array.from({ length: 61 }, (_, i) => minuteCandle(ts - (60 - i) * MIN, i === 60 ? 0 : 20_000));
    let at = NOW;
    const lastHour = vi.fn(async () => last(at));
    const waking = new WakingCoins({ hourly: () => hourly(60_000), lastHour, now: () => ({ ts: at, ...day(3e6, at) }) });
    const lookups = { oiChange: () => null, pumps: () => null };
    waking.reload(["AUSDT"]);
    expect(waking.step([market("AUSDT", 3e6, { live: false })], NOW, lookups).event.known).toBe(0);
    expect(lastHour).not.toHaveBeenCalled(); // its turnover may be an old one
    waking.step([market("AUSDT", 3e6)], NOW, lookups);
    await settled();
    expect(waking.hourTurnover("AUSDT", NOW, day(3e6, NOW))?.value).toBeCloseTo(60 * 20_000);
    // half an hour later 900K more were traded, and half a usual hour left the 24 h
    expect(waking.hourTurnover("AUSDT", NOW + 30 * MIN, day(3e6 + 900_000 - 30_000, NOW + 30 * MIN))?.value).toBeCloseTo(30 * 20_000 + 900_000);
    // the samples run out in a gap: nothing is known until the hour is loaded again
    for (let m = 0; m <= 10; m++) waking.sample("AUSDT", NOW + m * MIN, day(3e6, NOW + m * MIN));
    at = NOW + 75 * MIN;
    expect(waking.hourTurnover("AUSDT", at, day(3e6, at))).toBeNull();
    waking.reload(["AUSDT"]);
    waking.step([market("AUSDT", 3e6, { asOf: at })], at, lookups);
    await settled();
    expect(waking.hourTurnover("AUSDT", at, day(3e6, at))?.value).toBeCloseTo(60 * 20_000);
  });

  test("a coin that is not known for a while keeps its place and its time, and its row for two minutes", () => {
    const { waking, step } = setup({ AUSDT: hourly(50_000) }, { AUSDT: 1e6 });
    const awake = [market("AUSDT", grown(30))];
    step(awake, NOW);
    for (let m = 1; m <= 3; m++) waking.sample("AUSDT", NOW + m * MIN, day(grown(30), NOW + m * MIN));
    // the samples from NOW + 4 min on were not taken
    const rows = (min: number) => step([market("AUSDT", grown(60))], NOW + min * MIN).event.rows.map((r) => r.since);
    expect(rows(65)).toEqual([NOW]);
    const lost = NOW + 65 * MIN;
    expect(step(awake, lost + 90_000).event).toMatchObject({ rows: [{ since: NOW }], known: 0 });
    expect(step(awake, lost + 3 * MIN).event).toMatchObject({ rows: [], known: 0 });
    for (let m = 60; m >= 0; m--) waking.sample("AUSDT", lost + (70 - m) * MIN, day(1e6, lost + (70 - m) * MIN));
    expect(step([market("AUSDT", grown(30))], lost + 70 * MIN).event.rows.map((r) => r.since)).toEqual([NOW]);
  });

  describe("a 24h turnover is renewed only when the coin trades", () => {
    // yesterday 1.5M were traded in the one minute from 12:10; today the coin trades as it always does
    const BURST = NOW - DAY + 10 * MIN;
    const LEAVES = BURST + DAY + MIN;
    const minutes = async (_symbol: string, from: number) =>
      Array.from({ length: 60 }, (_, i) => minuteCandle(from + i * MIN, from + i * MIN === BURST ? 1.5e6 : 50_000 / 60));
    const lookups = { oiChange: () => null, pumps: () => null };
    /** The turnover of its 24 h at a moment, with `more` traded today on top of the usual. */
    const at = (t: number, more = 0) => day((t < LEAVES ? 6.5e6 : 5e6) + more, t);

    async function coin(until: number) {
      const waking = new WakingCoins({ hourly: () => hourly(50_000, { 24: 1.5e6 + 50_000 }), minutes, now: () => ({ ts: until, ...at(until) }) });
      for (let t = NOW - HOUR; t <= until; t += MIN) waking.sample("AUSDT", t, at(t));
      const step = (ts: number, d: DayTurnover, live = true) => waking.step([market("AUSDT", d.quoteVolume24h, { asOf: d.asOf, live })], ts, lookups);
      step(until, at(until));
      await settled(); // the minutes of yesterday's hour are here
      return { waking, step };
    }

    test("yesterday's burst does not count twice while the coin has not traded since it left the 24 h", async () => {
      const { waking, step } = await coin(LEAVES - MIN);
      const late = at(LEAVES - 500);
      for (const sec of [0, 5, 60]) expect(step(LEAVES + sec * 1000, late)).toMatchObject({ event: { rows: [], known: 1 }, woke: [] });
      expect(waking.hourTurnover("AUSDT", LEAVES + 5000, late)?.value).toBeCloseTo(50_000, -4);
      // nor before it leaves: the minute that is going on still counts in the 24 h as a whole
      expect(waking.hourTurnover("AUSDT", LEAVES - 30_000, at(LEAVES - 30_000))?.value).toBeLessThan(51_000);
    });

    test("an hour after such a minute the coin is as awake as it is, and does not drop out for a minute", async () => {
      const { waking, step } = await coin(LEAVES - MIN);
      waking.sample("AUSDT", LEAVES + 200, at(LEAVES - 500)); // the first value of the minute is still the one before it
      for (let t = LEAVES + MIN; t <= LEAVES + HOUR; t += MIN) waking.sample("AUSDT", t, at(t));
      const now = LEAVES + HOUR + 10_000;
      step(now, at(now, 650_000));
      await settled();
      expect(step(now, at(now, 650_000)).event.rows.map((r) => Math.round(r.times))).toEqual([14]);
    });

    test("the loaded hour goes on from the turnover it came with, also when that one is of the minute before", async () => {
      // the candles come a second after the burst left the 24 h, the coin has not traded since
      const lastHour = async () => Array.from({ length: 61 }, (_, i) => minuteCandle(LEAVES - (60 - i) * MIN, i === 60 ? 0 : 50_000 / 60));
      const waking = new WakingCoins({ hourly: () => hourly(50_000, { 24: 1.5e6 + 50_000 }), minutes, lastHour, now: () => ({ ts: LEAVES + 1000, ...at(LEAVES - 500) }) });
      const step = (ts: number, more = 0) => waking.step([market("AUSDT", at(ts, more).quoteVolume24h, { asOf: ts })], ts, lookups).event;
      waking.reload(["AUSDT"]);
      step(LEAVES + 1000);
      await settled();
      step(LEAVES + 20 * MIN, 600_000);
      await settled(); // the minutes of yesterday's hour
      expect(step(LEAVES + 20 * MIN, 600_000).rows.map((r) => Math.round(r.times))).toEqual([13]);
    });

    test("a coin that trades again after hours of silence is asked for by the minutes of all these hours", async () => {
      const asked = vi.fn(async (_symbol: string, from: number) => Array.from({ length: 60 }, (_, i) => minuteCandle(from + i * MIN, i === 30 ? 1.5e6 : 0)));
      const waking = new WakingCoins({ hourly: () => hourly(50_000, { 27: 1.5e6 }), minutes: asked, now: () => ({ ts: NOW, ...at(NOW) }) });
      const lastTrade = NOW - 3 * HOUR + 10 * MIN;
      for (let m = 60; m >= 0; m--) waking.sample("AUSDT", NOW - m * MIN, day(6.5e6, lastTrade));
      // 2 h 50 min of yesterday have left at once: the burst and 100K in the two hours after it; 600K were traded just now
      const step = () => waking.step([market("AUSDT", 6.5e6 - 1.6e6 + 600_000)], NOW, lookups).event;
      expect(step().known).toBe(0);
      expect(asked.mock.calls).toEqual([["AUSDT", NOW - 27 * HOUR]]);
      await settled();
      expect(step().rows.map((r) => Math.round(r.times))).toEqual([12]);
    });

    test("a coin that has not traded since a gap in the stream is unknown: nobody is told of it, and it keeps its place", async () => {
      const { step } = await coin(NOW);
      expect(step(NOW + 5000, at(NOW + 5000, 600_000)).event.rows).toHaveLength(1);
      const old = at(NOW + 5000, 600_000);
      const back = NOW + 30 * MIN; // yesterday's burst left while nothing came
      for (const sec of [0, 5, 10]) {
        expect(step(back + sec * 1000, old, false)).toMatchObject({ event: { rows: [], known: 0 }, woke: [] });
        await settled();
      }
      step(back + 15_000, at(back + 15_000, 600_000));
      await settled(); // the minutes of yesterday's hour
      expect(step(back + 20_000, at(back + 20_000, 600_000)).event.rows.map((r) => r.since)).toEqual([NOW + 5000]);
    });
  });

  test("an hour of yesterday that is not stored yet leaves the coin unknown", () => {
    const { step } = setup({ AUSDT: hourly(50_000, { 25: 0 }) }, { AUSDT: 1e6 });
    expect(step([market("AUSDT", 9e6)]).event).toMatchObject({ rows: [], known: 0 });
  });

  test("the loaded hour is joined with the turnover of the moment it came, not of the one it was asked for", async () => {
    let now = { ts: NOW, ...day(3e6, NOW) };
    const lastHour = async () => {
      now = { ts: NOW + 2000, ...day(3.5e6, NOW + 2000) }; // 500K were traded meanwhile, and are in the candles
      return Array.from({ length: 61 }, (_, i) => minuteCandle(NOW - (60 - i) * MIN, i === 60 ? 500_000 : 1000));
    };
    const waking = new WakingCoins({ hourly: () => hourly(50_000), lastHour, now: () => now });
    waking.reload(["AUSDT"]);
    waking.step([market("AUSDT", 3e6)], NOW, { oiChange: () => null, pumps: () => null });
    await settled();
    expect(waking.hourTurnover("AUSDT", NOW + 5000, day(3.5e6, NOW + 5000))?.value).toBeCloseTo(560_000, -4);
  });

  describe("requests that fail", () => {
    const names = Array.from({ length: 60 }, (_, i) => `C${String(i).padStart(2, "0")}USDT`);
    const failing = new Set(names.slice(0, 20));
    const lookups = { oiChange: () => null, pumps: () => null };
    /** Twenty coins that never answer stand first. */
    const answer = (asked: string[], candles: Candle[]) => async (symbol: string) => {
      asked.push(symbol);
      if (failing.has(symbol)) throw new Error("offline");
      return candles;
    };
    const now = () => ({ ts: NOW, ...day(5e6, NOW) });

    test("coins whose last hour does not load do not keep the others from theirs, 20 requests at a time", async () => {
      const asked: string[] = [];
      const waking = new WakingCoins({ hourly: () => hourly(50_000), lastHour: answer(asked, [minuteCandle(NOW - HOUR, 1)]), now });
      waking.reload(names);
      const markets = names.map((s) => market(s, 5e6));
      for (const [sec, coins] of [[0, 20], [5, 40], [10, 60], [15, 60]] as const) {
        waking.step(renewed(markets, NOW + sec * 1000), NOW + sec * 1000, lookups);
        await settled();
        expect(new Set(asked).size).toBe(coins);
      }
      expect(asked).toHaveLength(60); // the failed ones wait their minute
    });

    test("nor do coins whose hour of yesterday does not load", async () => {
      const asked: string[] = [];
      const quiet = Array.from({ length: 60 }, (_, i) => minuteCandle(NOW - 25 * HOUR + i * MIN, 1000));
      const waking = new WakingCoins({ hourly: () => hourly(50_000, { 25: 1.5e6 }), minutes: answer(asked, quiet), now });
      for (const s of names) for (let m = 60; m >= 0; m--) waking.sample(s, NOW - m * MIN, day(5e6, NOW - m * MIN));
      const markets = names.map((s) => market(s, 5e6));
      for (const [sec, coins] of [[0, 20], [5, 40], [10, 60], [15, 60]] as const) {
        waking.step(renewed(markets, NOW + sec * 1000), NOW + sec * 1000, lookups);
        await settled();
        expect(new Set(asked).size).toBe(coins);
      }
      expect(asked).toHaveLength(60);
    });
  });

  test("one coin whose hours cannot be read does not hold up the others, and is named with its error", () => {
    const onError = vi.fn();
    const { step } = setup({ GOODUSDT: hourly(50_000) }, { BADUSDT: 1e6, GOODUSDT: 1e6 }, {
      hourly: (symbol) => { if (symbol === "BADUSDT") throw new Error("unreadable"); return hourly(50_000); }, onError,
    });
    expect(step([market("BADUSDT", 9e6), market("GOODUSDT", grown(12))]).event.rows.map((r) => r.symbol)).toEqual(["GOODUSDT"]);
    expect(onError.mock.calls).toEqual([[new Error("unreadable"), "BADUSDT"]]);
  });

  test("the usual hours are read a few coins at a step, and again after a while", () => {
    const asked: string[] = [];
    const waking = new WakingCoins({ hourly: (symbol) => { asked.push(symbol); return hourly(1000); }, now: () => ({ ts: NOW, ...day(1e6, NOW) }) });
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
