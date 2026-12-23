import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { htfLevels } from "@/lib/levels/zones";
import { BreakoutScreener, KLINE_PROTOCOL, type KlineRoute } from "@/lib/screener/breakout-screener";
import { ScreenerEngine } from "@/lib/screener/engine";
import type { ImpulseMode } from "@/lib/screener/impulse";
import type { JournalEntry } from "@/lib/signals/journal";
import type { Candle, HtfTF, OIPoint, TF } from "@/lib/types";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import { packMinutes, type SymbolHistory } from "./history";
import { DailyLevels, replay, type Replayed, type ReplayOptions } from "./replay";
import { aggregate, dailySwings, HOUR_MS, madeUpMinutes, MIN_MS } from "./testing/market";

const START = Date.parse("2026-11-10T12:00:00Z");
const DAY_MS = 24 * HOUR_MS;
const BOTH = { impulse: true, breakout: true, impulseMode: "move" } as const;
const quiet = { info: vi.fn(), warn: vi.fn() };

function historyOf(minutes: Candle[], over: Partial<SymbolHistory> = {}): SymbolHistory {
  return { symbol: "AUSDT", from: minutes[0].t, minutes: packMinutes(minutes), daily: [], oi: [], hourly: [], ratios: [], ...over };
}

type Signal = Exclude<Replayed, { kind: "hint" | "reversal" }>;
function replayed(history: SymbolHistory, opts: Partial<ReplayOptions> = {}): Signal[] {
  const out: Signal[] = [];
  replay(history, { ...BOTH, ...opts }, (event) => { if (event.kind !== "hint" && event.kind !== "reversal") out.push(event); });
  return out;
}

/** What the screener writes into its journal, without what the replay does not know (R₅, the restart memo, columns of the table). */
const journaled = (events: Signal[]) => events.map(({ kind, ts, event }) => ({
  kind, ts, event: event.type === "raised" ? "raised" : "state", row: rowOf(event.row),
}));
function rowOf(row: object) {
  const rest = { ...row } as Record<string, unknown>;
  for (const key of ["r5Pct", "memo", "oiChg15mPct", "rvol5m", "sr"]) delete rest[key];
  return rest;
}

/**
 * The live screener, whole: `ScreenerEngine` with `BreakoutScreener` on fake sockets and a fake clock. The candles reach it
 * as Binance sends them: `!miniTicker@arr`, `kline_15m` and `kline_5m` with the forming candle, a frame at every point
 * where the price of the minute changes (open, first extreme, second extreme, close), history over REST.
 */
async function live(
  minutes: Candle[], start: number, daily: Candle[], oi: (nowMs: number) => number | null, impulseMode: ImpulseMode,
): Promise<JournalEntry[]> {
  vi.setSystemTime(start - 1000); // so the engine looks at whole seconds, and is warm at `start`
  const server = new FakeWsServer();
  const klines = new FakeWsServer();
  const journal: JournalEntry[] = [];
  const past = (tf: TF | HtfTF, limit: number): Candle[] => {
    const now = Date.now();
    if (tf === "1d") {
      const day = Math.floor(now / DAY_MS) * DAY_MS;
      const open = minutes.find((m) => m.t >= day)!.o;
      return [...daily.filter((d) => d.t < day), { ...daily[0], t: day, o: open, h: open, l: open, c: open, closed: false }].slice(-limit);
    }
    const tfMs = tf === "15m" ? 15 * MIN_MS : 5 * MIN_MS;
    return aggregate(minutes.filter((m) => m.t + MIN_MS <= now + 1000), tfMs).map((k) => ({ ...k, closed: k.t + tfMs <= now + 1000 })).slice(-limit);
  };
  const breakout = new BreakoutScreener({
    ws: new WsManager<KlineRoute>({ baseUrl: "wss://fake.test", protocol: KLINE_PROTOCOL, createSocket: klines.createSocket, log: quiet }),
    loadKlines: async (_symbol, tf, limit) => past(tf, limit),
    oiChange45m: () => oi(Date.now()),
    weightLimit: () => 2400, usedWeight1m: () => 0, log: quiet,
  });
  const engine = new ScreenerEngine({
    ws: new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quiet }),
    loadListed: async () => [{ symbol: "AUSDT", baseAsset: "A", tickSize: "0.01", pricePrecision: 2 }],
    loadTickers: async () => [{ symbol: "AUSDT", last: 100, change24hPct: 0, high24h: 100, low24h: 100, quoteVolume24h: 50_000_000 } as never],
    now: () => Date.now(), breakout, impulseMode: () => impulseMode, journal: (entries) => journal.push(...entries), log: quiet,
  });
  engine.start();
  await vi.advanceTimersByTimeAsync(0);

  const send = (tf: "5m" | "15m", tfMs: number, m: Candle, part: Candle, closed: boolean) => {
    const t = Math.floor(m.t / tfMs) * tfMs;
    const [k] = aggregate([...minutes.filter((x) => x.t >= t && x.t < m.t), part], tfMs);
    klines.push("market", {
      e: "kline", E: Date.now(), s: "AUSDT", k: {
        t, T: t + tfMs - 1, s: "AUSDT", i: tf, o: String(k.o), h: String(k.h), l: String(k.l), c: String(k.c), v: String(k.v), q: String(k.qv),
        Q: String(k.takerBuyQv), V: "0", n: Math.round(k.trades), x: closed,
      },
    });
  };
  for (const [i, m] of minutes.entries()) {
    if (m.t < start) continue;
    const turnover = minutes.slice(Math.max(0, i - 1440), i).reduce((sum, x) => sum + x.qv, 0);
    const [first, second] = m.c >= m.o ? [m.l, m.h] : [m.h, m.l];
    const prices = [m.o, first, second, m.c];
    for (const [j, sec] of [0, 20, 39, 59].entries()) {
      // the clock stands a moment before the second at which the engine looks at the market
      await vi.advanceTimersByTimeAsync(m.t + sec * 1000 - 1 - Date.now());
      const before = minutes[i - 1];
      if (j === 0) for (const [tf, ms] of [["5m", 5 * MIN_MS], ["15m", 15 * MIN_MS]] as const) if (m.t % ms === 0) send(tf, ms, before, before, true);
      const seen = prices.slice(0, j + 1);
      const part = { ...m, h: Math.max(...seen), l: Math.min(...seen), c: prices[j], v: (m.v * j) / 3, qv: (m.qv * j) / 3, takerBuyQv: (m.takerBuyQv * j) / 3, trades: (m.trades * j) / 3 };
      send("5m", 5 * MIN_MS, m, part, false);
      send("15m", 15 * MIN_MS, m, part, false);
      server.push("market", [{ e: "24hrMiniTicker", E: Date.now(), s: "AUSDT", c: String(prices[j]), o: "100", h: "110", l: "90", q: String(turnover) }]);
      await vi.advanceTimersByTimeAsync(1);
    }
  }
  engine.stop();
  return journal;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test.each([
  [2, "move", 1], [4, "volatility", 1], [7, "move", 1],
  // The coin joins the Universe on the way: its turnover grows over 20M. The market is one without a Breakout in that very
  // minute: live the Universe is looked through once a minute at a phase of its own, so there the two may differ by up to a minute
  [9, "move", 0.42],
] as const)("the live screener and the backtest raise the same Signals with the same rows on the same candles (market %i, %s, volume × %d)", async (seed, impulseMode, volume) => {
  const lead = 50 * 60; // the 200 closed 15m candles
  const minutes = madeUpMinutes(START - lead * MIN_MS, lead + 14 * 60, seed, lead + 10)
    .map((m) => ({ ...m, qv: Math.round(m.qv * volume), takerBuyQv: Math.round(m.takerBuyQv * volume) }));
  const daily = dailySwings(START);
  const points: OIPoint[] = Array.from({ length: 200 }, (_, i) => ({ t: START + (i - 20) * 5 * MIN_MS, oi: 1000 + 40 * Math.sin(i / 3), oiUsdt: 0 }));
  const oi = (now: number) => {
    const at = Math.floor(now / MIN_MS) * MIN_MS; // the replay reads OI once a minute
    const last = points.filter((p) => p.t + 5 * MIN_MS <= at).at(-1)!;
    const before = points.find((p) => p.t === last.t - 45 * MIN_MS)!;
    return (last.oi / before.oi - 1) * 100;
  };
  const events = replayed(historyOf(minutes, { daily, oi: points }), { impulseMode });
  const journal = await live(minutes, START, daily, oi, impulseMode);

  expect(journaled(events)).toEqual(journal.map((e) => ({ kind: e.kind, ts: e.ts, event: e.event, row: rowOf(e.payload as object) })));
  if (volume < 1) {
    const enough = minutes.map((_, i) => i >= lead && minutes.slice(i - 1440, i).reduce((sum, m) => sum + m.qv, 0) >= 20_000_000);
    expect(enough.slice(lead).filter((on, i, all) => i > 0 && on !== all[i - 1]).length).toBeGreaterThan(0);
    return;
  }
  // the zones and the OI do take part in the strengths compared above
  const strengths = (list: Signal[]) => list.map(({ event }) => ("strength" in event.row ? event.row.strength : null));
  expect(strengths(replayed(historyOf(minutes, { oi: points }), { impulseMode }))).not.toEqual(strengths(events));
  expect(strengths(replayed(historyOf(minutes, { daily }), { impulseMode }))).not.toEqual(strengths(events));
  // the markets are chosen so that every state comes up
  const kinds = new Set(events.map(({ kind, event }) => `${kind} ${event.row.state}`));
  expect([...kinds].sort()).toEqual([
    "breakout15m breaking", "breakout15m confirmed", "breakout15m expired", "breakout15m failed", "breakout15m preparing",
    "impulse5m active", "impulse5m expired", "impulse5m tail",
  ]);
}, 60_000);

/** Flat at 100 with `qv` a minute. */
const flat = (from: number, count: number, qv = 30_000): Candle[] =>
  Array.from({ length: count }, (_, i) => ({ t: from + i * MIN_MS, o: 100, h: 100, l: 100, c: 100, v: qv / 100, qv, takerBuyQv: qv / 2, trades: 10, closed: true }));
const spike = (minutes: Candle[], at: number, to: number) =>
  minutes.map((m, i) => (i < at ? m : { ...m, o: i === at ? 100 : to, h: to, l: i === at ? 100 : to, c: to }));

test("an Impulse needs 10M of turnover over the last 24 hours, as it does live", () => {
  // 1440 minutes at 7 000 are 10.08M, at 6 900 9.94M
  const raised = (qv: number) => replayed(historyOf(spike(flat(START, 1500, qv), 1450, 106))).filter((e) => e.event.type === "raised");
  expect(raised(7000).map((e) => [e.kind, e.event.row.side, e.ts])).toEqual([["impulse5m", "long", START + 1450 * MIN_MS + 39_000]]);
  expect(raised(6900)).toEqual([]);
});

test("a Breakout needs 200 closed 15m candles, 20M of turnover and three days since the listing", () => {
  const minutes = madeUpMinutes(START, 5 * 1440, 4);
  const first = (history: SymbolHistory) => (replayed(history, { impulse: false })[0]?.ts - START) / HOUR_MS;
  expect(first(historyOf(minutes))).toBeGreaterThanOrEqual(50);
  expect(first(historyOf(minutes))).toBeLessThan(72);
  // the history was asked for from a day earlier: the first candle is the listing
  expect(first(historyOf(minutes, { from: START - DAY_MS }))).toBeGreaterThanOrEqual(72);
  const thin = minutes.map((m) => ({ ...m, qv: m.qv / 10, takerBuyQv: m.takerBuyQv / 10 }));
  expect(replayed(historyOf(thin), { impulse: false })).toEqual([]);
});

test("a move over missing minutes is not an Impulse", () => {
  const minutes = spike(flat(START, 1500), 1450, 106);
  expect(replayed(historyOf(minutes))).not.toEqual([]);
  const jump = minutes.map((m, i) => (i === 1450 ? { ...m, o: 106, l: 106 } : m));
  expect(replayed(historyOf(jump))).not.toEqual([]); // the same jump between two minutes in a row is one
  expect(replayed(historyOf(jump.filter((_, i) => i !== 1449)))).toEqual([]);
});

test("a coin with daily candles from before its first minute is not a new one", () => {
  const minutes = madeUpMinutes(START, 4 * 1440, 4);
  const day = { ...minutes[0], t: START - DAY_MS / 2 - 5 * DAY_MS };
  const first = (daily: Candle[]) => (replayed(historyOf(minutes, { from: START - DAY_MS, daily }), { impulse: false })[0].ts - START) / HOUR_MS;
  expect(first([])).toBeGreaterThanOrEqual(72);
  expect(first([day])).toBeLessThan(72);
});

test("the daily zones are those of the closed days, a minute after the next day opens", () => {
  const today = Date.parse("2026-11-10T00:00:00Z");
  const daily = aggregate(madeUpMinutes(today - 80 * DAY_MS, 80 * 1440, 7, 1e9), DAY_MS).map((d, i) => ({ ...d, h: d.h + (i % 5), l: d.l - (i % 7) }));
  // yesterday breaks through everything: with it the zones are different ones
  daily[79] = { ...daily[79], h: 140, l: 60, c: 135 };
  const live = (day: number, open: number) => htfLevels(
    [...daily.filter((d) => d.t < day), { ...daily[0], t: day, o: open, h: open, l: open, c: open, closed: false }], "1d", day,
  );
  const zones = new DailyLevels(daily);
  zones.open(today - DAY_MS, 100);
  const before = zones.at(today - 1);
  expect(before).toEqual(live(today - DAY_MS, 100));
  zones.open(today, 135);
  expect(zones.at(today)).toEqual(before);
  expect(zones.at(today + MIN_MS)).toEqual(live(today, 135));
  expect(zones.at(today + MIN_MS)).not.toEqual(before);
});

test("the replay knows nothing of the minutes to come", () => {
  const minutes = madeUpMinutes(START, 4 * 1440, 9);
  const cut = 3 * 1440 + 321;
  const until = START + cut * MIN_MS;
  expect(replayed(historyOf(minutes.slice(0, cut)))).toEqual(replayed(historyOf(minutes)).filter((e) => e.ts < until));
});
