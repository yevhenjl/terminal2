import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { openDb } from "@/lib/db/open";
import type { PlanHistory } from "@/lib/types";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import type { ReversalRow } from "./events";
import { exhaustionScore } from "./exhaustion";
import { ReversalJournal } from "./journal";
import { ON_DEMAND_PROTOCOL, type OnDemandRoute } from "./one-minute-feed";
import { ReversalEngine, type ReversalEngineOptions, type ReversalMarket, type ReversalStep } from "./reversal-engine";
import { candlesAt, MIN, priceAt, PUMP_AT } from "./testing/pump-fade";

const log = { info: vi.fn(), warn: vi.fn() };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(PUMP_AT + 19.5 * MIN);
  log.warn.mockClear();
});
afterEach(() => vi.useRealTimers());

const market = (over: Partial<ReversalMarket> = {}): ReversalMarket => {
  const { closed, forming } = candlesAt(Date.now(), 5, 130);
  return {
    closed5m: closed, forming5m: forming, price: priceAt(Date.now()), tickAt: Date.now(), impulse: null, levels: null, liquidations: { long: 0, short: 0 },
    cascadeUsdt: null, btcChg15mPct: 0, tickSize: "0.01", ...over,
  };
};

function setup(over: Partial<ReversalEngineOptions> = {}) {
  const server = new FakeWsServer();
  const db = openDb(":memory:");
  const journal = new ReversalJournal(db);
  const engine = new ReversalEngine({
    ws: new WsManager<OnDemandRoute>({ baseUrl: "wss://fake.test", protocol: ON_DEMAND_PROTOCOL, createSocket: server.createSocket, log }),
    loadKlines: async (_, __, limit) => {
      const { closed, forming } = candlesAt(Date.now(), 1, limit);
      return forming ? [...closed.slice(1), forming] : closed;
    },
    oiChangePct: () => null, spreadBps: () => 2, funding8hPct: () => null, riskUsdt: () => 10, takerFeeBps: () => 5, weights: () => DEFAULTS.reversal.weights, planHistory: () => null, now: () => Date.now(), log,
    journal: (entries) => journal.record(entries), loadLatest: (since) => journal.latest(since), ...over,
  });
  // the server has run for a while: right after a start the state waits for the late components
  const at = Date.now();
  vi.setSystemTime(at - 60 * MIN);
  engine.start();
  vi.setSystemTime(at);
  const steps: ReversalStep[] = [];
  /** Once a second up to a minute of the pump. */
  const run = async (minute: number, focus: string[], candidates: string[], of: (symbol: string) => ReversalMarket | null = () => market()) => {
    while (Date.now() < PUMP_AT + minute * MIN) {
      const step = engine.tick({ ts: Date.now(), focus: new Set(focus), candidates, market: of });
      if (step) steps.push(step);
      // the 1m stream: each close as it comes
      if ((Date.now() - PUMP_AT) % MIN === 0) {
        const k = candlesAt(Date.now(), 1, 1).closed[0];
        for (const row of engine.rows()) {
          server.push("market", {
            e: "kline", E: Date.now(), s: row.symbol,
            k: { t: k.t, i: "1m", x: true, n: 1, o: `${k.o}`, h: `${k.h}`, l: `${k.l}`, c: `${k.c}`, v: `${k.v}`, q: `${k.qv}`, Q: `${k.takerBuyQv}` },
          });
        }
      }
      await vi.advanceTimersByTimeAsync(1000);
    }
  };
  return { server, db, journal, engine, steps, run };
}

const names = (n: number) => Array.from({ length: n }, (_, i) => `C${String(i).padStart(2, "0")}USDT`);

test("acceptance: at most 20 symbols get the streams, Focus among them, and only those can reach the Trigger", async () => {
  const { server, engine, run } = setup();
  const candidates = names(25);
  // every symbol is exhausted; the weakest one is the one on the chart
  const of = (symbol: string) => market(symbol === "MINEUSDT" ? { btcChg15mPct: 3 } : {});
  await run(21, ["MINEUSDT"], candidates, of);
  const rows = new Map(engine.rows().map((r) => [r.symbol, r]));
  expect(rows.size).toBe(26);
  expect([...rows.values()].every((r) => r.state === "exhaustion")).toBe(true);
  expect(rows.get("MINEUSDT")!.e).toBeLessThan(rows.get("C00USDT")!.e);

  const streams = server.subscriptionsOf("market");
  expect(DEFAULTS.reversal.maxOnDemandStreams).toBe(20);
  expect(streams.filter((s) => s.endsWith("@kline_1m"))).toHaveLength(20);
  expect(streams.filter((s) => s.endsWith("@aggTrade"))).toHaveLength(20);
  expect(streams).toContain("mineusdt@kline_1m");
  expect(rows.get("MINEUSDT")!.oneMinute).toBe("ok");
  const without = [...rows.values()].filter((r) => r.oneMinute === "none").map((r) => r.symbol);
  expect(without).toHaveLength(6);

  await run(24.5, ["MINEUSDT"], candidates, of);
  for (const row of engine.rows()) expect(row.state, row.symbol).toBe(without.includes(row.symbol) ? "exhaustion" : "trigger");
  engine.stop();
  await vi.advanceTimersByTimeAsync(1000);
  expect(server.subscriptionsOf("market")).toEqual([]);
});

test("a new Focus symbol takes the streams of the weakest Candidate", async () => {
  const { server, run } = setup();
  const of = (symbol: string) => market(symbol === "C07USDT" ? { btcChg15mPct: 3 } : {});
  await run(20.5, [], names(20), of);
  expect(server.subscriptionsOf("market")).toContain("c07usdt@kline_1m");
  await run(21, ["MINEUSDT"], names(20), of);
  const streams = server.subscriptionsOf("market");
  expect(streams).toContain("mineusdt@kline_1m");
  expect(streams).not.toContain("c07usdt@kline_1m");
  expect(streams).toHaveLength(40);
});

test("rows are sent when they change, a symbol without a Setup as removed; every state goes to the journal", async () => {
  const { steps, engine, journal, run } = setup();
  await run(25, ["XUSDT"], []);
  expect(engine.side("XUSDT")).toBe("short");
  const states = steps.flatMap((s) => s.event.rows.map((r) => r.state));
  expect([...new Set(states)]).toEqual(["trendAlive", "exhaustion", "trigger"]);
  const quiet = steps.length;
  await run(25.5, ["XUSDT"], []);
  expect(steps).toHaveLength(quiet); // a plan does not change
  expect(steps.flatMap((s) => s.hints.map((h) => h.ruleId))).toEqual(["H23", "H24"]);

  await run(38, ["XUSDT"], []);
  expect(engine.side("XUSDT")).toBeNull();
  const lines = journal.latest(0);
  expect(lines.map((l) => [l.side, l.state])).toEqual([["short", "ended"], ["long", expect.any(String)]]);
  expect(lines[0].payload).toMatchObject({ outcome: "tp3", plan: { entry: 104.8 } });
  // told in the second it ended, and once more when it goes off the show
  const told = () => steps.flatMap((s) => s.event.endedPlans ? [s.event.endedPlans.map((p) => p.outcome)] : []);
  expect(told()).toEqual([["tp3"]]);
  expect(engine.endedPlans()).toHaveLength(1);
  // the fade began a Setup of its own; nobody looks at the symbol any more
  expect(steps.flatMap((s) => s.event.removed)).toEqual([]);
  await run(44, [], []);
  expect(steps.flatMap((s) => s.event.removed)).toEqual(["XUSDT"]);
  expect(told()).toEqual([["tp3"], []]);
});

test("the backtest's history is in the row by its side; H24 is critical only when it confirms a profit", async () => {
  let short: PlanHistory | null = { n: 1000, tp1Share: 0.73, expectancyR: -0.14, seR: 0.01 };
  const { steps, engine, journal, run } = setup({ planHistory: (side) => (side === "short" ? short : { n: 1, tp1Share: 1, expectancyR: 1, seR: null }) });
  await run(23.5, ["XUSDT"], []);
  expect(engine.rows()).toEqual([expect.objectContaining({ state: "exhaustion", history: short, calibrated: false })]);
  // a run ends: the row is sent again
  const before = steps.length;
  short = { n: 1000, tp1Share: 0.73, expectancyR: 0.14, seR: 0.01 };
  await run(23.6, ["XUSDT"], []);
  expect(steps.slice(before).flatMap((s) => s.event.rows)[0]).toMatchObject({ history: short, calibrated: true });
  await run(24.5, ["XUSDT"], []);
  const h24 = (list: ReversalStep[]) => list.flatMap((s) => s.hints).filter((h) => h.ruleId === "H24").map((h) => h.severity);
  expect(h24(steps)).toEqual(["critical"]);
  expect(journal.latest(0)[0].payload).toMatchObject({ state: "trigger", history: short, calibrated: true });

  const loses = setup({ planHistory: () => ({ n: 1000, tp1Share: 0.73, expectancyR: -0.14, seR: 0.01 }) });
  vi.setSystemTime(PUMP_AT);
  await loses.run(24.5, ["XUSDT"], []);
  expect(h24(loses.steps)).toEqual(["info"]);
});

test("E is made with the weights of the settings", async () => {
  const weights = { ...DEFAULTS.reversal.weights, vwap: 0, ema: 0, climax: 0 };
  const { engine, run } = setup({ weights: () => weights });
  await run(20.5, ["XUSDT"], []);
  const [{ e, components }] = engine.rows();
  expect(e).toBeCloseTo(exhaustionScore(components, weights), 1);
  expect(Math.abs(e - exhaustionScore(components))).toBeGreaterThan(5);
});

test("TP1 and the end of a plan are told at the very trade", async () => {
  const { engine, trade } = await withPlan();
  const heard: ReversalStep[] = [];
  engine.listen((step) => heard.push(step));
  trade(103.6);
  trade(103.6);
  expect(heard).toEqual([{ event: { ts: Date.now(), rows: [expect.objectContaining({ state: "trigger", tp1At: Date.now() })], removed: [] }, hints: [] }]);
  trade(104.7);
  expect(heard).toHaveLength(2);
  expect(heard[1].event).toMatchObject({ rows: [], removed: ["XUSDT"], endedPlans: [{ symbol: "XUSDT", outcome: "breakEven" }] });
});

test("a restart goes on with the open plan, and does not tell it again", async () => {
  const first = setup();
  await first.run(24.5, ["XUSDT"], []);
  first.engine.stop();
  const second = setup({ loadLatest: (since) => first.journal.latest(since) });
  expect(second.engine.rows()).toEqual(first.engine.rows());
  await second.run(25.5, ["XUSDT"], []);
  expect(second.steps.flatMap((s) => s.hints)).toEqual([]);
  expect(second.engine.side("XUSDT")).toBe("short");
});

test("TP1 in a journal line of an earlier version, in the memo, is not forgotten", async () => {
  const first = setup();
  await first.run(24.5, ["XUSDT"], []);
  first.engine.onPrice("XUSDT", 103.6);
  const [{ state, payload }] = first.journal.latest(0);
  const { tp1At, memo, ...row } = payload as ReversalRow & { memo: object };
  expect(tp1At).toBe(Date.now());
  const second = setup({ loadLatest: () => [{ state, payload: { ...row, memo: { ...memo, tp1At } } }] });
  expect(second.engine.rows()).toEqual(first.engine.rows());
});

test("one symbol that fails does not stop the others", async () => {
  const { engine, run } = setup();
  await run(20.5, [], ["BADUSDT", "XUSDT"], (symbol) => {
    if (symbol === "BADUSDT") throw new Error("no");
    return market();
  });
  expect(engine.rows().map((r) => r.symbol)).toEqual(["XUSDT"]);
  expect(log.warn).toHaveBeenCalledTimes(1);
});

test("an unreadable journal does not stop the start", () => {
  const { engine } = setup({ loadLatest: () => { throw new Error("locked"); } });
  expect(engine.rows()).toEqual([]);
  const { engine: other } = setup({ loadLatest: () => [{ state: "trigger", payload: { from: "another version" } }] });
  expect(other.rows()).toEqual([]);
});

test("a symbol that leaves Exhaustion keeps its streams for a minute: going back and forth loads the history once", async () => {
  const loads = vi.fn(async (_: string, __: "1m", limit: number) => candlesAt(Date.now(), 1, limit).closed);
  const { server, engine, run } = setup({ loadKlines: loads });
  // the climax and the takers of the fade are missing every other second, so E goes below 40
  const weak = () => ({ ...market({ btcChg15mPct: 3 }), closed5m: candlesAt(PUMP_AT + 15 * MIN, 5, 130).closed });
  let calls = 0;
  await run(22, ["XUSDT"], [], () => (++calls % 4 < 2 ? market() : weak()));
  expect(loads).toHaveBeenCalledTimes(1);
  expect(engine.rows()).toHaveLength(1);
  await run(23.5, ["XUSDT"], [], weak);
  expect(engine.rows()[0].state).toBe("trendAlive");
  expect(server.subscriptionsOf("market")).toEqual([]);
});

test("a trade that changes nothing does not look at the rows", async () => {
  const { engine, run } = setup();
  await run(24.5, ["XUSDT"], []);
  const stringify = vi.spyOn(JSON, "stringify");
  for (let i = 0; i < 100; i++) engine.onPrice("XUSDT", 104.5);
  expect(stringify).not.toHaveBeenCalled();
  stringify.mockRestore();
});

/** The plan of the pump: TP1 103.67, break-even 104.653. */
async function withPlan() {
  const { server, engine, steps, run } = setup();
  engine.listen((step) => steps.push(step));
  await run(24.5, ["XUSDT"], []);
  const lagMs = DEFAULTS.reversal.onDemand.tickerLagSec * 1000;
  return {
    engine, lagMs,
    trade: (price: number) => server.push("market", { e: "aggTrade", E: Date.now(), s: "XUSDT", a: 1, p: `${price}`, q: "1", f: 1, l: 1, T: Date.now(), m: false }),
    tick: (over: Partial<ReversalMarket>, focus = ["XUSDT"]) => engine.tick({ ts: Date.now(), focus: new Set(focus), candidates: [], market: () => market(over) }),
  };
}

test("a ticker price from before TP1 is not a way back to break-even, however long it stands", async () => {
  const { engine, lagMs, trade, tick } = await withPlan();
  const tickAt = Date.now();
  trade(103.66);
  expect(engine.rows()[0].tp1At).toBe(tickAt);
  // the ticker is behind: both ways it comes in
  engine.onPrice("XUSDT", 104.7);
  tick({ price: 104.7 });
  expect(engine.rows()[0]).toMatchObject({ state: "trigger" });
  // both feeds stand still: the ticker price does not get newer
  await vi.advanceTimersByTimeAsync(lagMs * 3);
  tick({ price: 104.7, tickAt });
  expect(engine.rows()[0]).toMatchObject({ state: "trigger" });
  // nor is it newer than a trade that has just come
  trade(104);
  engine.onPrice("XUSDT", 104.7);
  tick({ price: 104.7 });
  expect(engine.rows()[0]).toMatchObject({ state: "trigger" });
  // it comes anew, and no trade does
  await vi.advanceTimersByTimeAsync(lagMs + 1);
  tick({ price: 104.7 });
  expect(engine.endedPlans()).toMatchObject([{ outcome: "breakEven" }]);
});

test("a trade from before TP1 is not a way back either, when the candles showed TP1", async () => {
  const { engine, trade, tick } = await withPlan();
  trade(104.7);
  await vi.advanceTimersByTimeAsync(1000);
  const { closed5m, forming5m } = market();
  const dipped = { closed5m, forming5m: { ...forming5m!, t: Date.now(), l: 103.6 } };
  tick({ ...dipped, price: 103.62 });
  expect(engine.rows()[0].tp1At).toBe(Date.now());
  await vi.advanceTimersByTimeAsync(500);
  tick({ ...dipped, price: 103.62 });
  expect(engine.rows()[0]).toMatchObject({ state: "trigger" });
  // the next trade is
  trade(104.7);
  expect(engine.endedPlans()).toMatchObject([{ outcome: "breakEven" }]);
});
