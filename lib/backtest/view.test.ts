import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { BacktestGridCell, BacktestTrade } from "@/lib/types";
import type { Barriers } from "./barriers";
import { metricsByEvent } from "./metrics";
import { backtestRequest, GRID } from "./params";
import { bestCells, eventLabel, eventsOf, eventTrade, formProblem, GRID_COLUMNS, gridRows, lastDays, listTrades, pageSearch, paramsText, parseSymbols, periodOf, rCurve, readPageView, scoreOf, shownEvents, strengthDeciles, type PageView } from "./view";

const MIN = 60_000;
const BARRIERS: Barriers = { kTp: 1, kSl: 1, horizonBars: 12, execution: "takerTaker", feeBps: 5, makerFeeBps: 2, slippageBps: 3 };
const trade = (over: Partial<BacktestTrade>): BacktestTrade => ({
  runId: "r", symbol: "AUSDT", event: "impulse5m", side: "long", signalTs: 0, entryTs: 0, entry: 100, exitTs: 5 * MIN, exit: 101, atr: 1,
  outcome: 1, r: 1, strength: null, ...over,
});

test("the R curve goes by the exits and falls as far as the drawdown of the metrics", () => {
  // entered first, closed last: in the order of the entries the curve would fall by 1 only
  const trades = [
    trade({ entryTs: 1 * MIN, exitTs: 50 * MIN, r: 2 }), trade({ entryTs: 2 * MIN, exitTs: 20 * MIN, r: -1 }),
    trade({ entryTs: 3 * MIN, exitTs: 10 * MIN, r: 0.5 }), trade({ entryTs: 4 * MIN, exitTs: 30 * MIN, r: -1 }),
    trade({ entryTs: 5 * MIN, exitTs: 30 * MIN, r: -0.25, symbol: "BUSDT" }),
  ];
  const curve = rCurve(trades, 0);
  expect(curve).toEqual([{ t: 0, r: 0 }, { t: 10 * MIN, r: 0.5 }, { t: 20 * MIN, r: -0.5 }, { t: 30 * MIN, r: -1.75 }, { t: 50 * MIN, r: 0.25 }]);
  const { impulse5m } = metricsByEvent(trades, BARRIERS);
  let peak = 0, fall = 0;
  for (const { r } of curve) { peak = Math.max(peak, r); fall = Math.max(fall, peak - r); }
  expect(fall).toBe(impulse5m.maxDdR);
  expect(curve.at(-1)!.r).toBeCloseTo(impulse5m.avgR * impulse5m.n);
});

test("deciles by strength: ten equal parts from the weakest, the same strength never split, trades without one left out", () => {
  const even = Array.from({ length: 20 }, (_, i) => trade({ strength: 99 - i, r: i < 4 ? 1 : -1, outcome: i < 4 ? 1 : -1 }));
  const rows = strengthDeciles([...even, trade({ strength: null })]);
  expect(rows.map((r) => r.decile)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(rows[0]).toEqual({ decile: 1, n: 2, hitRate: 0, expectancyR: -1, from: 80, to: 81 });
  expect(rows[9]).toEqual({ decile: 10, n: 2, hitRate: 1, expectancyR: 1, from: 98, to: 99 });

  const tied = strengthDeciles([...Array.from({ length: 6 }, () => trade({ strength: 50 })), ...[60, 70, 80, 90].map((strength) => trade({ strength, r: 0, outcome: 0 }))]);
  expect(tied.map(({ decile, n }) => [decile, n])).toEqual([[1, 6], [7, 1], [8, 1], [9, 1], [10, 1]]);
  expect(strengthDeciles([trade({})])).toEqual([]);
});

test("symbols typed by hand", () => {
  expect(parseSymbols(" btc, SOLUSDT;eth\n龙虾 BTC,usdc")).toEqual({ symbols: ["BTCUSDT", "SOLUSDT", "ETHUSDT", "龙虾USDT", "USDCUSDT"], bad: [] });
  expect(parseSymbols("BTC, E-TH")).toEqual({ symbols: ["BTCUSDT"], bad: ["E-TH"] });
});

test("the period holds both of its days, UTC; what cannot be run is told", () => {
  expect(periodOf("2026-11-01", "2026-11-01")).toEqual({ from: Date.parse("2026-11-01"), to: Date.parse("2026-11-02") });
  expect(periodOf("2026-11-02", "2026-11-01")).toBeNull();
  expect(periodOf("", "2026-11-01")).toBeNull();
  expect(lastDays(7, Date.parse("2026-12-23T08:00:00Z"))).toEqual({ first: "2026-12-16", last: "2026-12-22" });
  const day = periodOf("2026-11-01", "2026-11-01");
  expect(formProblem("top50", day, 1)).toBeNull();
  expect(formProblem(parseSymbols("a-b"), day, 1)).toContain("A-B");
  expect(formProblem(parseSymbols(""), day, 1)).toContain("хотя бы одну монету");
  expect(formProblem(parseSymbols(Array.from({ length: 101 }, (_, i) => `C${i}`).join(" ")), day, 1)).toContain("100 монет");
  expect(formProblem("top50", null, 1)).toContain("не позже");
  expect(formProblem("top50", periodOf("2025-01-01", "2026-11-01"), 1)).toContain("400 дней");
  expect(formProblem("top50", day, 0)).toContain("тип событий");
  const run = backtestRequest.parse({ symbols: "top50", ...day!, kTp: 1.5 });
  expect(paramsText(run)).toBe("01.11–01.11 · TP 1.5 · SL 1 · T 12");
  expect(paramsText({ ...run, execution: "makerEntry" })).toBe("01.11–01.11 · TP 1.5 · SL 1 · T 12 · лимит");
});

test("the view goes into the address and back", () => {
  const view: PageView = { run: "abc", event: "breakout15m:breaking", sort: "worst", trade: 0 };
  expect(readPageView(new URLSearchParams(pageSearch(view)))).toEqual(view);
  const plain: PageView = { run: null, event: null, sort: "newest", trade: null };
  expect(pageSearch(plain)).toBe("");
  expect(readPageView(new URLSearchParams("sort=odd&trade=x"))).toEqual(plain);
});

test("the list: cut to an event, sorted, each trade with its place in the run", () => {
  const trades = [trade({ signalTs: 1, r: 1 }), trade({ signalTs: 2, r: -1, event: "breakout15m:breaking" }), trade({ signalTs: 3, r: 0 })];
  const ids = (...args: [string | null, PageView["sort"]]) => listTrades(trades, ...args).map((t) => t.index);
  expect(ids(null, "newest")).toEqual([2, 1, 0]);
  expect(ids(null, "best")).toEqual([0, 2, 1]);
  expect(ids("impulse5m", "worst")).toEqual([2, 0]);
  const metrics = metricsByEvent([...trades, trade({ event: "a new one" })], BARRIERS);
  expect(eventsOf(metrics)).toEqual(["impulse5m", "breakout15m:breaking", "a new one"]);
});

test("Hints and the rating: their place, their names and the trade behind each", () => {
  const events = ["hint:H12", "ratingTop", "hint:H04", "breakout15m:confirmed", "impulse5m"];
  const sorted = eventsOf(metricsByEvent(events.map((event) => trade({ event })), BARRIERS));
  expect(sorted).toEqual(["impulse5m", "breakout15m:confirmed", "ratingTop", "hint:H04", "hint:H12"]);
  expect(sorted.map(eventLabel)).toEqual(["Импульс", "Подтверждён", "Топ рейтинга", "H04 Ложный пробой", "H12 Аномальный объём"]);
  expect(eventLabel("hint:H26")).toBe("H26 Цена далеко от VWAP");
  expect(eventLabel("hint:H99")).toBe("hint:H99");
  expect(sorted.map(eventTrade)).toEqual([null, null, null, "против ложного пробоя", "по направлению свечи"]);
  // tens of thousands of trades would flatten the curves of the Signals
  expect(shownEvents(sorted, null)).toEqual(["impulse5m", "breakout15m:confirmed"]);
  expect(shownEvents(sorted, "hint:H04")).toEqual(["hint:H04"]);
  expect(shownEvents(["ratingTop"], null)).toEqual(["ratingTop"]);
  expect(shownEvents(["hint:H04", "hint:H12"], null)).toEqual([]);
});

test("the grid as a table, and the best cell of each event that has enough trades", () => {
  const cells = (event: string, n: number, avgR: (i: number) => number): BacktestGridCell[] =>
    GRID.map((cell, i) => ({ event, ...cell, n, hitRate: 0.5, avgR: avgR(i), seR: null, baseline: null }));
  const grid = [...cells("a", 300, (i) => -Math.abs(i - 20)), ...cells("b", DEFAULTS.backtest.minEvents - 1, () => 5)];
  const rows = gridRows(grid, "a");
  expect(rows.map((r) => `${r.execution} ${r.horizonBars}`)).toEqual(["takerTaker 6", "takerTaker 12", "takerTaker 24", "makerEntry 6", "makerEntry 12", "makerEntry 24"]);
  for (const { execution, horizonBars, cells: row } of rows) {
    expect(row.map((c) => ({ kSl: c!.kSl, kTp: c!.kTp }))).toEqual(GRID_COLUMNS);
    expect(row.every((c) => c!.event === "a" && c!.execution === execution && c!.horizonBars === horizonBars)).toBe(true);
  }
  expect(bestCells(grid, ["b", "a"])).toEqual([{ event: "a", ...GRID[20], n: 300, hitRate: 0.5, avgR: expect.closeTo(0), seR: null, baseline: null }]);
  expect(gridRows(grid, "c").flatMap((r) => r.cells).every((c) => c === undefined)).toBe(true);
});

test("the Reversal Setups: their place among the Signals, and deciles of one score only", () => {
  const m = {} as never;
  const events = eventsOf({ "hint:H12": m, "reversal:long": m, "reversal:short": m, ratingTop: m, impulse5m: m, "breakout15m:breaking": m });
  expect(events).toEqual(["impulse5m", "breakout15m:breaking", "ratingTop", "reversal:short", "reversal:long", "hint:H12"]);
  expect(shownEvents(events, null)).toEqual(["impulse5m", "breakout15m:breaking", "reversal:short", "reversal:long"]);
  expect(eventLabel("reversal:short")).toBe("Разворот в шорт");
  expect(eventTrade("reversal:long")).toContain("по плану");
  // k·ATR₅ of the form has no part in a run of these alone
  const text = (list: string[]) => paramsText(backtestRequest.parse({ symbols: ["AUSDT"], from: Date.parse("2026-11-01"), to: Date.parse("2026-11-08"), events: list }));
  expect(text(["reversal"])).toBe("01.11–07.11 · развороты по плану");
  expect(text(["reversal", "impulse5m"])).toBe("01.11–07.11 · TP 1 · SL 1 · T 12");
  const title = (shown: string[]) => scoreOf(shown).title;
  expect([title(["ratingTop"]), title(["reversal:long"]), title(["reversal:short", "reversal:long"])]).toEqual(["Топ рейтинга по децилям SR", "Триггеры разворота по децилям E", "Триггеры разворота по децилям E"]);
  // E and the Breakout Strength next to each other are two scales
  const mixed = scoreOf(["breakout15m:breaking", "reversal:long"]);
  expect([mixed.title, mixed.has("breakout15m:breaking"), mixed.has("reversal:long")]).toEqual(["По децилям силы Пробоя", true, false]);
});
