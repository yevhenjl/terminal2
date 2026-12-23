import { expect, test } from "vitest";
import type { BacktestParams, Candle } from "@/lib/types";
import { BarrierSimulator } from "./barriers";
import { packMinutes, type SymbolHistory } from "./history";
import { backtestRequest, GRID } from "./params";
import { BacktestSession, entryOf, type SessionResult } from "./session";
import { aggregate, dailySwings, HOUR_MS, madeUpMinutes, MIN_MS } from "./testing/market";

const DAY_MS = 24 * HOUR_MS;
const FROM = Date.parse("2026-11-10T00:00:00Z");
const LEAD = 3;
const DAYS = 6;
const COINS = ["AUSDT", "BUSDT", "CUSDT"];
const minutesOf = Object.fromEntries(COINS.map((symbol, i) => [symbol, madeUpMinutes(FROM - LEAD * DAY_MS, (LEAD + DAYS) * 1440 + 200, i + 2)])) as Record<string, Candle[]>;

/** From the middle of the period on this coin trades so little that it leaves the Universe (20M), but not the Impulse's floor (10M). */
const THIN = "THINUSDT";
minutesOf[THIN] = madeUpMinutes(FROM - LEAD * DAY_MS, (LEAD + DAYS) * 1440 + 200, 3)
  .map((m) => (m.t < FROM + 2 * DAY_MS ? m : { ...m, qv: m.qv * 0.24, v: m.v * 0.24, takerBuyQv: m.takerBuyQv * 0.24 }));

function historyOf(symbol: string): SymbolHistory {
  const from = FROM - LEAD * DAY_MS;
  return {
    symbol, from, minutes: packMinutes(minutesOf[symbol]), daily: dailySwings(FROM + DAYS * DAY_MS, 90),
    oi: Array.from({ length: (LEAD + DAYS) * 288 }, (_, i) => ({ t: from + i * 5 * MIN_MS, oi: 1000 + 60 * Math.sin(i / 3), oiUsdt: 0 })),
    ratios: Array.from({ length: (LEAD + DAYS) * 288 }, (_, i) => ({ t: from + i * 5 * MIN_MS, ratio: 2.4 + Math.sin(i / 40) })),
    hourly: aggregate(minutesOf[symbol], HOUR_MS),
  };
}
const paramsOf = (over: Partial<Record<keyof BacktestParams, unknown>> = {}) =>
  backtestRequest.parse({ symbols: COINS, from: FROM, to: FROM + DAYS * DAY_MS, events: ["breakout15m", "impulse5m", "hint", "ratingTop"], ...over });

function run(params = paramsOf(), symbols: readonly string[] = COINS): SessionResult {
  let result: SessionResult | null = null;
  const session = new BacktestSession((reply) => { if (reply.type === "result") result = reply.result; });
  session.handle({ type: "params", params });
  session.handle({ type: "benchmark", minutes: packMinutes(minutesOf.AUSDT) });
  for (const symbol of symbols) session.handle({ type: "symbol", history: historyOf(symbol) });
  session.handle({ type: "finish" });
  return result!;
}
const all = run();

test("the order of the coins changes nothing, with every kind of event", () => {
  // but the last digit of a sum: `runBacktest` has one order for the same coins
  const rounded = (result: SessionResult) => JSON.parse(JSON.stringify(result, (_, v) => (typeof v === "number" ? Number(v.toPrecision(10)) : v)));
  expect(rounded(run(paramsOf(), ["CUSDT", "AUSDT", "BUSDT"]))).toEqual(rounded(all));
  const kinds = new Set(all.trades.map((t) => t.event.split(":")[0]));
  expect(kinds).toEqual(new Set(["breakout15m", "impulse5m", "hint", "ratingTop"]));
});

test("the baseline of a trade is the average of the same entry on the other coins", () => {
  // the coins are in the Universe all the time: their turnover is far above 20M and the warm-up lies before the period
  const params = paramsOf();
  const simulators = COINS.map((symbol) => ({ symbol, simulator: new BarrierSimulator(packMinutes(minutesOf[symbol]), [params]) }));
  for (const event of ["hint:H12", "ratingTop", "breakout15m:breaking"]) {
    const trades = all.trades.filter((t) => t.event === event);
    const others = trades.map(({ symbol, side, signalTs }) => {
      const rs = simulators.filter((s) => s.symbol !== symbol).map(({ symbol: other, simulator }) => {
        const trade = simulator.trade(other, { event, side, signalTs, strength: null });
        if (typeof trade === "string") throw new Error(trade);
        return trade.r;
      });
      return rs.reduce((a, b) => a + b, 0) / rs.length;
    });
    const avgR = others.reduce((a, b) => a + b, 0) / others.length;
    const { n, avgR: own, baseline } = all.metrics[event];
    expect(trades.length).toBeGreaterThan(20);
    expect(baseline).toMatchObject({ n, avgR: expect.closeTo(avgR, 5), edgeR: expect.closeTo(own - avgR, 5) });
  }
});

test("a cell of the grid is a run with its settings, for every event", () => {
  const cell = GRID.find((c) => c.execution === "makerEntry" && c.kTp === 2 && c.kSl === 0.75 && c.horizonBars === 6)!;
  const alone = run(paramsOf(cell));
  const row = (event: string) => {
    const found = all.grid.find((g) => g.event === event && Object.entries(cell).every(([key, value]) => g[key as keyof typeof cell] === value))!;
    return { n: found.n, hitRate: found.hitRate, avgR: found.avgR, edgeR: found.baseline!.edgeR };
  };
  expect(Object.keys(alone.metrics).length).toBeGreaterThan(8);
  for (const [event, m] of Object.entries(alone.metrics)) {
    expect(row(event)).toEqual({ n: m.n, hitRate: expect.closeTo(m.hitRate, 10), avgR: expect.closeTo(m.avgR, 5), edgeR: expect.closeTo(m.baseline!.edgeR, 5) });
  }
  expect(alone.skipped.unfilled).toBeGreaterThan(0);
  expect(all.skipped.unfilled).toBe(0);
  // 36 cells of every event, and the run's own settings are one of them
  expect(all.grid).toHaveLength(36 * Object.keys(all.metrics).length);
  const own = all.grid.find((g) => g.event === "ratingTop" && g.execution === "takerTaker" && g.kTp === 1 && g.kSl === 1 && g.horizonBars === 12)!;
  expect(own).toMatchObject({ n: all.metrics.ratingTop.n, avgR: expect.closeTo(all.metrics.ratingTop.avgR, 5) });
});

test("ratingTop: the best of every 5 minutes, SR as the strength; a longer list holds the shorter one", () => {
  const trades = (topN: number) => run(paramsOf({ events: ["ratingTop"], topN })).trades;
  const [one, two] = [trades(1), trades(2)];
  const key = (t: (typeof one)[number]) => `${t.symbol} ${t.signalTs}`;
  expect(new Set(one.map((t) => t.signalTs)).size).toBe(one.length);
  expect(one.length).toBeGreaterThan(500);
  expect(two.length).toBeGreaterThan(one.length);
  const inTwo = new Set(two.map(key));
  expect(one.every((t) => inTwo.has(key(t)))).toBe(true);
  for (const t of one) {
    expect(t.signalTs % (5 * MIN_MS)).toBe(0);
    expect(t.entryTs).toBe(t.signalTs);
    expect(t.strength).toBeGreaterThanOrEqual(Math.max(...two.filter((x) => x.signalTs === t.signalTs).map((x) => x.strength!)));
  }
});

test("only the events asked for are traded; «Ложный пробой» counts as its Hint H04, against the Breakout", () => {
  expect(new Set(run(paramsOf({ events: ["impulse5m"] })).trades.map((t) => t.event))).toEqual(new Set(["impulse5m"]));
  const hints = run(paramsOf({ events: ["hint"], baseline: false }));
  expect(hints.trades.every((t) => t.event.startsWith("hint:"))).toBe(true);
  expect(hints.trades.some((t) => t.event === "hint:H04")).toBe(true);
  expect(Object.values(hints.metrics).every((m) => m.baseline === null)).toBe(true);
  const failed = { kind: "breakout15m", ts: 1, event: { type: "state", row: { state: "failed", side: "long", strength: 60 } } } as never;
  expect(entryOf(failed, ["hint"])).toEqual({ event: "hint:H04", side: "short", signalTs: 1, strength: null });
  expect(entryOf(failed, ["breakout15m"])).toBeNull();
});

test("a coin outside the Universe is in no baseline and raises no Hints; its Impulses are still compared with the coins inside", () => {
  const params = paramsOf({ events: ["impulse5m", "hint"] });
  const { trades, metrics } = run(params, ["AUSDT", "BUSDT", THIN]);
  const inUniverse = (symbol: string, t: number) => {
    const at = (t - minutesOf[symbol][0].t) / MIN_MS;
    return minutesOf[symbol].slice(at - 1440, at).reduce((sum, m) => sum + m.qv, 0) >= 20_000_000;
  };
  const minuteOf = (t: number) => Math.floor(t / MIN_MS) * MIN_MS;
  const outside = trades.filter((t) => t.symbol === THIN && !inUniverse(THIN, minuteOf(t.signalTs)));
  expect(new Set(outside.map((t) => t.event))).toEqual(new Set(["impulse5m"]));
  expect(trades.some((t) => t.symbol === THIN && t.event === "hint:H12")).toBe(true);

  const coins = ["AUSDT", "BUSDT", THIN].map((symbol) => ({ symbol, simulator: new BarrierSimulator(packMinutes(minutesOf[symbol]), [params]) }));
  for (const event of ["impulse5m", "hint:H12"]) {
    const others = trades.filter((t) => t.event === event).map(({ symbol, side, entryTs }) => {
      const rs = coins.filter((c) => c.symbol !== symbol && inUniverse(c.symbol, entryTs)).map((c) => {
        const trade = c.simulator.trade(c.symbol, { event, side, signalTs: entryTs, strength: null });
        if (typeof trade === "string") throw new Error(trade);
        return trade.r;
      });
      return rs.reduce((a, b) => a + b, 0) / rs.length;
    });
    expect(metrics[event].baseline).toMatchObject({ n: others.length, avgR: expect.closeTo(others.reduce((a, b) => a + b, 0) / others.length, 5) });
  }
});
