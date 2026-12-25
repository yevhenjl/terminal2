import { expect, test, vi } from "vitest";
import { openDb } from "@/lib/db/open";
import { DAY_MS, dayName, INTERVAL_MS } from "./archive/files";
import type { HistoryGap } from "./archive/loader";
import { backtestRequest } from "./params";
import { ranges, runBacktest, type RunOptions } from "./run";
import { BacktestRunner, BusyError, type BacktestProgress } from "./runner";
import type { SessionRequest } from "./session";
import { BacktestStore } from "./store";
import { localThread } from "./testing/local-thread";
import { aggregate, madeUpMinutes } from "./testing/market";

const FROM = Date.parse("2026-11-10T00:00:00Z");
const NOW = FROM + 40 * DAY_MS;
const quiet = { info: vi.fn(), warn: vi.fn() };
const request = (over: object = {}) => backtestRequest.parse({ symbols: ["AUSDT", "BUSDT"], from: FROM, to: FROM + 2 * DAY_MS, ...over });

/** History made up from the symbol's name; `delayMs` lets a symbol come late. */
function loader(over: { delayMs?: (symbol: string) => number; gaps?: HistoryGap[]; fail?: string } = {}): RunOptions["loader"] {
  return {
    klines: async ({ symbol, interval, from, to }) => {
      await new Promise((done) => setTimeout(done, over.delayMs?.(symbol) ?? 0));
      if (over.fail === symbol) throw new Error("the archive does not answer");
      if (symbol === "NONEUSDT") return { rows: [], gaps: [{ date: dayName(from), reason: "absent" }] };
      if (interval === "1d") return { rows: aggregate(madeUpMinutes(from, (to - from) / 60_000 / 60, 5), INTERVAL_MS["1h"]).map((c, i) => ({ ...c, t: from + i * DAY_MS })), gaps: [] };
      return { rows: madeUpMinutes(from, (to - from) / 60_000, symbol.charCodeAt(0)), gaps: over.gaps ?? [] };
    },
    metrics: async ({ from, to }) => ({
      rows: Array.from({ length: (to - from) / 300_000 }, (_, i) => ({
        t: from + i * 300_000, oi: 1000 + (i % 17), oiUsdt: 1, topAccountsRatio: null, topPositionsRatio: null, longShortRatio: null, takerRatio: null,
      })),
      gaps: [],
    }),
  };
}

function setup(over: Partial<ConstructorParameters<typeof BacktestRunner>[0]> = {}) {
  const store = new BacktestStore(openDb(":memory:"));
  const runner = new BacktestRunner({ store: () => store, loader: loader(), topSymbols: async () => ["BUSDT"], thread: localThread, now: () => NOW, log: quiet, ...over });
  const seen: BacktestProgress[] = [];
  runner.onProgress((p) => seen.push(p));
  const finished = async (runId: string) => {
    await vi.waitFor(() => expect(["done", "error"]).toContain(runner.progress(runId)!.status), { timeout: 15_000, interval: 5 });
    return { report: runner.report(runId)!, trades: [...runner.trades(runId)].flat() };
  };
  return { store, runner, seen, over: finished };
}

test("the same parameters give the identical result, whatever comes first from the network", async () => {
  const first = setup();
  const one = await first.over(first.runner.start(request()));
  const again = await first.over(first.runner.start(request()));
  const late = setup({ loader: loader({ delayMs: (symbol) => (symbol === "AUSDT" ? 30 : 0) }) });
  const other = await late.over(late.runner.start(request({ symbols: ["BUSDT", "AUSDT"] })));
  const bare = ({ report, trades }: typeof one) => ({ report: { ...report, runId: "" }, trades: trades.map((t) => ({ ...t, runId: "" })) });
  expect(one.trades.length).toBeGreaterThan(30);
  expect(new Set(one.trades.map((t) => t.symbol))).toEqual(new Set(["AUSDT", "BUSDT"]));
  expect(bare(again)).toEqual(bare(one));
  expect(bare(other)).toEqual(bare(one));
});

test("with every kind of event and the maker entry too", async () => {
  const over = { events: ["breakout15m", "impulse5m", "hint", "ratingTop"], execution: "makerEntry", symbols: "top50" };
  const bare = ({ report, trades }: Awaited<ReturnType<ReturnType<typeof setup>["over"]>>) => ({ report: { ...report, runId: "", symbols: [] }, trades: trades.map((t) => ({ ...t, runId: "" })) });
  const results = [];
  for (const symbols of [["AUSDT", "BUSDT"], ["BUSDT", "AUSDT"]]) {
    const one = setup({ topSymbols: async () => symbols });
    results.push(bare(await one.over(one.runner.start(request(over)))));
  }
  expect(results[1]).toEqual(results[0]);
  const { report, trades } = results[0];
  expect(new Set(trades.map((t) => t.event.split(":")[0]))).toEqual(new Set(["breakout15m", "impulse5m", "hint", "ratingTop"]));
  expect(report.skipped.unfilled).toBeGreaterThan(0);
  expect(report.grid).toHaveLength(36 * new Set(report.grid.map((g) => g.event)).size);
  expect(report.disabled.map((d) => d.effect).join()).toMatch(/H06, H07, H13 и H29.*H11.*H19/);
  expect(report.warnings.join()).toContain("цена не вернулась к лимиту");
});

test("the report: metrics by event, what was off, the Signals of the period only", async () => {
  const { runner, over, seen } = setup();
  const runId = runner.start(request());
  const { report, trades } = await over(runId);
  expect(report).toMatchObject({ runId, status: "done", progress: 1, symbols: ["AUSDT", "BUSDT"], calibration: [], gaps: [], params: request() });
  expect(Object.keys(report.metrics)).toEqual(expect.arrayContaining(["breakout15m:breaking", "breakout15m:preparing"]));
  expect(Object.values(report.metrics).reduce((sum, m) => sum + m.n, 0)).toBe(trades.length);
  expect(report.disabled.map((d) => d.component)).toEqual(expect.arrayContaining(["Стакан", "Ликвидации"]));
  for (const trade of trades) {
    expect(trade.strength === null).toBe(trade.event === "impulse5m");
    expect(trade.signalTs).toBeGreaterThanOrEqual(FROM);
    expect(trade.signalTs).toBeLessThan(FROM + 2 * DAY_MS);
  }
  const progress = seen.map((p) => p.progress);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(progress.length).toBeGreaterThan(6);
  expect(seen.filter((p) => p.status !== "running")).toEqual([{ runId, status: "done", progress: 1 }]);
});

test("one run at a time; the next may start once it is over", async () => {
  const { runner, over } = setup();
  const runId = runner.start(request());
  expect(() => runner.start(request())).toThrow(BusyError);
  expect(runner.report(runId)).toMatchObject({ status: "running", metrics: {} });
  await over(runId);
  await over(runner.start(request({ symbols: ["AUSDT"] })));
});

test("a failed load ends the run with its reason; so does a stop of the server; nothing of it stays", async () => {
  const broken = setup({ loader: loader({ fail: "BUSDT" }) });
  const failed = await broken.over(broken.runner.start(request()));
  expect(failed).toMatchObject({ report: { status: "error", error: "the archive does not answer" }, trades: [] });

  const { runner, seen, over } = setup({ loader: loader({ delayMs: () => 60_000 }) });
  const runId = runner.start(request());
  await runner.stop();
  expect((await over(runId)).report).toMatchObject({ status: "error", error: "Прогон прерван остановкой сервера" });
  expect(seen.at(-1)).toMatchObject({ runId, status: "error" });
});

test("a cancelled run ends with its reason, its loads stop, and the next may start; a run that is over keeps its result", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const { klines, metrics } = loader();
  let hang = true;
  const { runner, over } = setup({
    loader: { metrics, klines: (range) => {
      signals.push(range.signal);
      return hang ? new Promise(() => {}) : klines(range);
    } },
  });
  const runId = runner.start(request());
  await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
  expect(await runner.cancel("other")).toBeNull();
  expect(await runner.cancel(runId)).toEqual({ runId, status: "error", progress: 0, error: "Прогон отменён" });
  expect(signals.every((signal) => signal?.aborted)).toBe(true);
  expect([...runner.trades(runId)]).toEqual([]);

  hang = false;
  const done = runner.start(request({ symbols: ["AUSDT"] }));
  const { trades } = await over(done);
  expect(await runner.cancel(done)).toBeNull();
  expect([...runner.trades(done)].flat()).toHaveLength(trades.length);
});

test("a cancel does not wait for the list of the top 50", async () => {
  const { runner } = setup({ topSymbols: () => new Promise(() => {}) });
  const runId = runner.start(request({ symbols: "top50" }));
  expect(await runner.cancel(runId)).toMatchObject({ status: "error", error: "Прогон отменён" });
});

test("a calibration is refused at the start when the period has no training and test", () => {
  const { runner } = setup();
  const over = { events: ["ratingTop"], calibrate: true };
  expect(() => runner.start(request(over))).toThrow("не меньше 37");
  // 37 days were asked for, but the last ones are not over
  expect(() => runner.start(request({ ...over, from: NOW - 37 * DAY_MS, to: NOW }))).toThrow("не меньше 37");
  expect(runner.list()).toEqual([]);
});

test("trades are read in chunks, in the order they were written", async () => {
  const store = new BacktestStore(openDb(":memory:"));
  const trades = Array.from({ length: 10_000 }, (_, i) => ({
    symbol: "AUSDT", event: i === 7000 || i === 9000 ? "hint:H12" : "impulse5m", side: "long" as const, signalTs: i, entryTs: i, entry: 1, exitTs: i, exit: 1, atr: 1, outcome: 0 as const, r: 0, strength: null,
  }));
  store.create("r", request(), NOW);
  await store.finish("r", { symbols: [], metrics: {}, grid: [], calibration: [], rating: null, reversal: null, disabled: [], gaps: [], skipped: { unfinished: 0, hole: 0, noAtr: 0, unfilled: 0 }, warnings: [] }, trades, NOW);
  const chunks = [...store.trades("r")];
  expect(chunks.map((chunk) => chunk.length)).toEqual([5000, 5000]);
  expect(chunks.flat().every((trade, i) => trade.signalTs === i && trade.runId === "r")).toBe(true);
  // of one event: also when a whole chunk has none of it
  expect([...store.trades("r", ["hint:H12"])].flat().map((trade) => trade.signalTs)).toEqual([7000, 9000]);
  expect([...store.trades("r", ["hint:H12", "impulse5m"])].flat()).toHaveLength(10_000);
  expect([...store.trades("r", [])]).toEqual([]);
});

test("the list: newest first, how each ended, the one that is going with its progress", async () => {
  let now = NOW;
  let hang = false;
  const { klines, metrics } = loader();
  const { runner, over } = setup({
    now: () => now++,
    loader: { metrics, klines: (range) => (hang && range.symbol === "BUSDT" ? new Promise(() => {}) : klines(range)) },
  });
  expect(runner.list()).toEqual([]);
  const first = runner.start(request({ symbols: ["AUSDT"] }));
  const { trades } = await over(first);
  hang = true;
  const second = runner.start(request());
  await vi.waitFor(() => expect(runner.progress(second)!.progress).toBeGreaterThan(0));
  const list = runner.list();
  expect(list).toMatchObject([{ runId: second, status: "running", n: 0 }, { runId: first, status: "done", progress: 1, n: trades.length, params: { symbols: ["AUSDT"] } }]);
  expect(list[0].progress).toBeGreaterThan(0);
  expect(list[0].createdTs).toBeGreaterThan(list[1].createdTs);
  await runner.cancel(second);
  expect(runner.list()[0]).toMatchObject({ runId: second, status: "error", error: "Прогон отменён" });
});

test("a report of an older version has no grid and no unfilled orders", async () => {
  const db = openDb(":memory:");
  const store = new BacktestStore(db);
  store.create("r", request(), NOW);
  db.prepare("UPDATE backtest_runs SET status = 'done', report = ? WHERE id = 'r'").run(JSON.stringify({ symbols: ["AUSDT"], metrics: {}, disabled: [], gaps: [], skipped: { unfinished: 1, hole: 0, noAtr: 0 }, warnings: [] }));
  expect(store.report("r")).toMatchObject({ symbols: ["AUSDT"], grid: [], skipped: { unfinished: 1 } });
});

test("a run that was going when the process died is an error at the next start", () => {
  const db = openDb(":memory:");
  new BacktestStore(db).create("r", request(), NOW);
  expect(new BacktestStore(db).report("r")).toMatchObject({ status: "error", progress: 0, error: "Прогон прерван остановкой сервера" });
  expect(new BacktestStore(db).report("other")).toBeNull();
});

test("top50 is what it was at the start, with a warning; a coin without candles and signals too late are told", async () => {
  const top = setup();
  const { report } = await top.over(top.runner.start(request({ symbols: "top50" })));
  expect(report).toMatchObject({ symbols: ["BUSDT"], params: { symbols: "top50" } });
  expect(report.warnings[0]).toContain("Топ-50");
  const none = setup();
  expect((await none.over(none.runner.start(request({ symbols: ["NONEUSDT"] })))).report).toMatchObject({
    status: "done", metrics: {}, gaps: [{ symbol: "NONEUSDT", series: "1m", reason: "absent" }], warnings: ["Нет свечей за период: NONEUSDT"],
  });
});

test("a run up to now stops where every trade can be over: the same parameters give the same later", async () => {
  let now = FROM + DAY_MS + 61_000;
  // like the archive and REST: only what has closed by now
  const { klines, metrics } = loader();
  const { runner, over } = setup({
    now: () => now,
    loader: { metrics, klines: async (range) => {
      const { rows, gaps } = await klines(range);
      return { rows: rows.filter((c) => c.t + INTERVAL_MS[range.interval] <= now), gaps };
    } },
  });
  const first = await over(runner.start(request()));
  expect(first.report.params.to).toBe(FROM + DAY_MS - 120 * 60_000); // the longest T of the grid is 24 candles
  expect(first.report.skipped).toEqual({ unfinished: 0, hole: 0, noAtr: 0, unfilled: 0 });
  now += 2 * 3_600_000;
  const later = await over(runner.start(first.report.params));
  expect({ ...later.report, runId: "" }).toEqual({ ...first.report, runId: "" });
  expect(later.trades.map((t) => ({ ...t, runId: "" }))).toEqual(first.trades.map((t) => ({ ...t, runId: "" })));
  expect(() => runner.start(request({ from: FROM + 3 * DAY_MS, to: FROM + 4 * DAY_MS }))).toThrow(RangeError);
});

test("a run whose result and failure could not be stored is over all the same", async () => {
  const { store, runner, over } = setup();
  store.finish = async () => { throw new Error("disk full"); };
  store.fail = () => { throw new Error("disk full"); };
  const runId = runner.start(request({ symbols: ["AUSDT"] }));
  expect((await over(runId)).report).toMatchObject({ status: "error", error: "disk full" });
});

test("the thread gets OI by the start of its 5 minutes and the long/short ratio at the time it was stamped with", async () => {
  const seen: SessionRequest[] = [];
  const stamps = [FROM + 300_000, FROM + 600_000];
  const { klines } = loader();
  await runBacktest({
    params: request({ symbols: ["AUSDT"], events: ["hint"] }), symbols: ["AUSDT"],
    loader: { klines, metrics: async () => ({
      rows: stamps.map((t, i) => ({ t, oi: 1000 + i, oiUsdt: 1, topAccountsRatio: null, topPositionsRatio: null, longShortRatio: 2 + i, takerRatio: null })), gaps: [],
    }) },
    thread: () => { const thread = localThread(); return { ...thread, post: (message, transfer) => { seen.push(message); thread.post(message, transfer); } }; },
  });
  const history = seen.flatMap((message) => (message.type === "symbol" ? [message.history] : []))[0];
  expect(history.oi.map(({ t, oi }) => [t, oi])).toEqual([[FROM, 1000], [FROM + 300_000, 1001]]);
  expect(history.ratios).toEqual([{ t: stamps[0], ratio: 2 }, { t: stamps[1], ratio: 3 }]);
});

test("days in a row of one reason are one gap", () => {
  const day = (d: number, reason: HistoryGap["reason"]): HistoryGap => ({ date: `2026-11-${String(d).padStart(2, "0")}`, reason });
  expect(ranges("A", "1m", [day(1, "absent"), day(2, "absent"), day(3, "partial"), day(5, "partial")])).toEqual([
    { symbol: "A", series: "1m", from: "2026-11-01", to: "2026-11-02", reason: "absent" },
    { symbol: "A", series: "1m", from: "2026-11-03", to: "2026-11-03", reason: "partial" },
    { symbol: "A", series: "1m", from: "2026-11-05", to: "2026-11-05", reason: "partial" },
  ]);
});

test("the plan card speaks from the runs that fit the settings, and again after a run ends", async () => {
  const { runner, store, over } = setup();
  const now = { reversalWeights: null, takerFeeBps: 5, impulseMode: "move" as const };
  const read = vi.spyOn(store, "planHistories");
  expect(runner.planHistories(now)).toEqual({ long: null, short: null });
  expect(runner.planHistories({ ...now })).toEqual({ long: null, short: null });
  expect(read).toHaveBeenCalledTimes(1); // it is asked every second
  await over(runner.start(request())); // a run without the Reversal Setups says nothing
  expect(runner.planHistories(now)).toEqual({ long: null, short: null });
  const { report, trades } = await over(runner.start(request({ events: ["reversal"], baseline: false, to: FROM + 4 * DAY_MS })));
  expect(trades.length).toBeGreaterThan(2);
  expect(runner.planHistories(now)).toEqual(report.reversal!.history);
  expect(runner.planHistories({ ...now, takerFeeBps: 4 })).toEqual({ long: null, short: null });
  read.mockImplementation(() => { throw new Error("the database is locked"); });
  expect(runner.planHistories(now)).toEqual({ long: null, short: null });
}, 30_000);

test("the Signals' history comes from the finished runs that hold them, with the run's own numbers", async () => {
  const { runner, over } = setup();
  const now = { takerFeeBps: 5, impulseMode: "move" as const };
  expect(runner.signalHistories(now)).toEqual({ impulse5m: null, breakout15m: null });
  const { report } = await over(runner.start(request({ to: FROM + 6 * DAY_MS })));
  await over(runner.start(request({ events: ["hint"] }))); // says nothing of them
  const of = (event: string) => {
    const m = report.metrics[event];
    return m ? { n: m.n, avgR: m.avgR, seR: m.seR, coins: 2, from: report.params.from, to: report.params.to } : null;
  };
  expect(report.metrics["breakout15m:confirmed"].n).toBeGreaterThan(0);
  expect(runner.signalHistories(now)).toEqual({ impulse5m: of("impulse5m"), breakout15m: of("breakout15m:confirmed") });
  expect(runner.signalHistories({ ...now, takerFeeBps: 4 })).toEqual({ impulse5m: null, breakout15m: null });
}, 30_000);
