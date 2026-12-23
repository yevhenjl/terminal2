import { expect, test } from "vitest";
import type { BacktestParams, Candle } from "@/lib/types";
import { packMinutes, type SymbolHistory } from "./history";
import { backtestRequest, costOf } from "./params";
import { BacktestSession, type SessionResult } from "./session";
import { aggregate, dailySwings, HOUR_MS, madeUpMinutes, MIN_MS } from "./testing/market";

const DAY_MS = 24 * HOUR_MS;
const FROM = Date.parse("2026-11-10T00:00:00Z");
const [LEAD, DAYS] = [3, 7];
const COINS = ["AUSDT", "BUSDT", "CUSDT"];
const START = FROM - LEAD * DAY_MS;
const minutesOf = Object.fromEntries(COINS.map((symbol, i) => [symbol, madeUpMinutes(START, (LEAD + DAYS) * 1440 + 200, i + 2)])) as Record<string, Candle[]>;
const historyOf = (symbol: string, minutes = minutesOf[symbol]): SymbolHistory => ({
  symbol, from: START, minutes: packMinutes(minutes), daily: dailySwings(FROM + DAYS * DAY_MS, 90), ratios: [], hourly: aggregate(minutes, HOUR_MS),
  oi: Array.from({ length: (LEAD + DAYS) * 288 }, (_, i) => ({ t: START + i * 5 * MIN_MS, oi: 1000 + 60 * Math.sin(i / 3), oiUsdt: 0 })),
});
const paramsOf = (over: Partial<Record<keyof BacktestParams, unknown>> = {}) =>
  backtestRequest.parse({ symbols: COINS, from: FROM, to: FROM + DAYS * DAY_MS, events: ["reversal"], ...over });

function run(params = paramsOf(), coins = COINS, minutes: Partial<Record<string, Candle[]>> = {}): SessionResult {
  let result: SessionResult | null = null;
  const session = new BacktestSession((reply) => { if (reply.type === "result") result = reply.result; });
  session.handle({ type: "params", params });
  session.handle({ type: "benchmark", minutes: packMinutes(minutesOf.AUSDT) });
  for (const symbol of coins) session.handle({ type: "symbol", history: historyOf(symbol, minutes[symbol]) });
  session.handle({ type: "finish" });
  return result!;
}
const rounded = <T>(x: T): T => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "number" ? Number(v.toPrecision(9)) : v)));
const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;

const params = paramsOf();
const all = run();
const report = all.reversal!;
const variant = (side: "long" | "short", execution = "takerTaker", exit = "tp1", of = report) =>
  of.variants.find((v) => v.side === side && !v.paying && v.execution === execution && v.exit === exit)!.stats;

test("the trades are the Triggers of either side with E ≥ 60, whole at TP1", () => {
  expect(Object.keys(all.metrics).sort()).toEqual(["reversal:long", "reversal:short"]);
  expect(all.trades.length).toBeGreaterThan(10);
  expect(all.grid).toEqual([]); // k·ATR₅ is not how a plan is made
  for (const trade of all.trades) {
    expect(trade.event).toBe(`reversal:${trade.side}`);
    expect(trade.strength).toBeGreaterThanOrEqual(60);
    // the Trigger comes with the close of a 1m candle, and the trade begins right there
    expect(trade.entryTs % MIN_MS).toBe(0);
    expect(trade.signalTs - trade.entryTs).toBeGreaterThanOrEqual(0);
    expect(trade.signalTs - trade.entryTs).toBeLessThanOrEqual(2000);
    expect(trade.exitTs - trade.entryTs).toBeLessThanOrEqual(30 * MIN_MS);
    const before = minutesOf[trade.symbol].find((m) => m.t === trade.entryTs - MIN_MS)!;
    expect(trade.entry).toBe(before.c);
  }
  // one plan at a time on a coin
  for (const symbol of COINS) {
    const own = all.trades.filter((t) => t.symbol === symbol);
    own.slice(1).forEach((trade, i) => expect(trade.entryTs).toBeGreaterThanOrEqual(own[i].exitTs));
  }
});

test("the table of the events, the variants, the deciles and the card speak of the same trades", () => {
  for (const side of ["long", "short"] as const) {
    const own = all.trades.filter((t) => t.side === side);
    const [metrics, stats, history] = [all.metrics[`reversal:${side}`], variant(side), report.history[side]!];
    expect(metrics).toMatchObject({ n: own.length, avgR: expect.closeTo(mean(own.map((t) => t.r)), 9) });
    expect(stats).toMatchObject({ n: own.length, avgR: expect.closeTo(metrics.avgR, 9), hitRate: metrics.hitRate, seR: metrics.seR });
    expect(stats.grossR - stats.avgR).toBeCloseTo(metrics.costR!, 9);
    expect(metrics.baseline).toMatchObject({ n: stats.baseline!.n, edgeR: stats.baseline!.edgeR });
    expect(history).toMatchObject({ n: own.length, tp1Share: metrics.hitRate });
    // the risk of the card holds the costs: a loss at the stop is −1, so nothing is as bad as in parts of the bare distance
    expect(Math.abs(history.expectancyR)).toBeLessThan(Math.abs(metrics.avgR));
    // every top or bottom with a structure break is in the deciles, more than became Triggers
    expect(report.deciles[side].reduce((sum, d) => sum + d.n, 0)).toBeGreaterThan(own.length);
    for (let i = 1; i < report.deciles[side].length; i++) expect(report.deciles[side][i].from).toBeGreaterThan(report.deciles[side][i - 1].to);
  }
  for (const side of ["long", "short"] as const) {
    // of a trade that took TP1 for less than the costs nothing is left
    const lost = all.trades.filter((t) => t.side === side && t.outcome === 1 && t.r <= 0).length;
    const { n } = report.history[side]!;
    expect(report.tp1BelowCosts[side]! * n).toBeGreaterThanOrEqual(lost - 1e-9);
    expect(report.tp1BelowCosts[side]).toBeLessThan(1);
  }
  const stopped = all.trades.filter((t) => t.outcome === -1 && Math.abs(t.r) < 3);
  expect(stopped.length).toBeGreaterThan(0);
  expect(report.calibration).toBeNull();
});

test("the baseline is the average of the same plans on the other coins; a run of one coin has none", () => {
  for (const side of ["long", "short"] as const) {
    const { n, avgR, baseline } = variant(side);
    expect(baseline!.n).toBe(n); // the coins are in the Universe all the time
    expect(baseline!.edgeR).toBeCloseTo(avgR - baseline!.avgR, 9);
  }
  const alone = run(params, ["AUSDT"]);
  expect(alone.reversal!.variants.every((v) => v.stats.baseline === null)).toBe(true);
  const own = all.trades.filter((t) => t.symbol === "AUSDT");
  expect(alone.trades).toEqual(own);
});

test("neither the order of the coins nor the other events change the Reversal Setups", () => {
  const { reversal, trades } = run(paramsOf({ events: ["reversal", "breakout15m", "impulse5m", "hint", "ratingTop"] }), ["CUSDT", "AUSDT", "BUSDT"]);
  expect(rounded(reversal)).toEqual(rounded(report));
  expect(trades.filter((t) => t.event.startsWith("reversal"))).toEqual(all.trades);
  expect(new Set(trades.map((t) => t.event.split(":")[0]))).toEqual(new Set(["breakout15m", "impulse5m", "hint", "ratingTop", "reversal"]));
});

test("with the limit entry the trades are those of its variant, and what was not offered or filled is counted", () => {
  const limit = run(paramsOf({ execution: "makerEntry" }));
  expect(limit.trades.length).toBeLessThan(all.trades.length);
  expect(limit.trades.length + limit.skipped.unfilled).toBe(all.trades.length);
  expect(limit.reversal!.history).toEqual(report.history); // the plan card speaks of the entry at the market
  const [stats, metrics] = [variant("short", "makerEntry", "tp1", limit.reversal!), limit.metrics["reversal:short"]];
  expect(stats).toEqual(variant("short", "makerEntry")); // the report has every variant whatever the run's own one is
  expect(stats).toMatchObject({ n: metrics.n, avgR: expect.closeTo(metrics.avgR, 9) });
});

test("costs are taken from the plan's own distance to the stop", () => {
  const free = run(paramsOf({ feeBps: 0, makerFeeBps: 0, slippageBps: 0, baseline: false }));
  expect(free.metrics["reversal:short"].baseline).toBeNull();
  // the plan itself knows the fee, but its prices do not depend on it
  expect(free.trades.map((t) => [t.symbol, t.entryTs, t.exit])).toEqual(all.trades.map((t) => [t.symbol, t.entryTs, t.exit]));
  free.trades.forEach((t, i) => {
    const risk = ((t.side === "long" ? 1 : -1) * (t.exit - t.entry)) / t.r;
    if (!Number.isFinite(risk)) return;
    expect(all.trades[i].r).toBeCloseTo(t.r - (costOf(params) * t.entry) / risk, 6);
  });
  expect(variant("short", "takerTaker", "tp1", free.reversal!).avgR).toBeCloseTo(variant("short").grossR, 9);
});

test("a Trigger outside the period is none, and one without the minutes of its longest plan is told as skipped", () => {
  const [from, to] = [FROM + DAY_MS, FROM + 3 * DAY_MS];
  const inner = run(paramsOf({ from, to }));
  expect(inner.trades).toEqual(all.trades.filter((t) => t.signalTs >= from && t.signalTs < to));
  /** The last Trigger of a coin that got no further than `minutes` after it, or that lacks one of them. */
  const after = (symbol: string, keep: (minute: number) => boolean) => {
    const { entryTs } = all.trades.filter((t) => t.symbol === symbol).at(-1)!;
    return { [symbol]: minutesOf[symbol].filter((m) => keep((m.t - entryTs) / MIN_MS)) };
  };
  const cut = run(params, COINS, { ...after("AUSDT", (m) => m < 120), ...after("BUSDT", (m) => m < 119), ...after("CUSDT", (m) => m !== 100) });
  expect(cut.skipped).toMatchObject({ unfinished: 1, hole: 1 });
  expect(cut.trades).toHaveLength(all.trades.length - 2);
});
