import { afterEach, beforeEach, expect, test, vi } from "vitest";
import fixture from "@/fixtures/breakout-15m.json";
import { openDb } from "@/lib/db/open";
import { KLINE_PROTOCOL, BreakoutScreener, type KlineRoute } from "@/lib/screener/breakout-screener";
import { ScreenerEngine } from "@/lib/screener/engine";
import type { BreakoutRow, ImpulseRow } from "@/lib/screener/events";
import type { Candle, Hint, HtfTF, ReversalPlan, Signal, TF } from "@/lib/types";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import type { ReversalRow } from "@/lib/reversal/events";
import type { ReversalMemo } from "@/lib/reversal/tracker";
import { breakoutHint, derivedHolds, impulseHint, reversalHint } from "./derived";
import { HintJournal } from "./journal";
import { hintSounds } from "./rules";

const MIN = 60_000;
const log = { info: vi.fn(), warn: vi.fn() };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

type Row = [number, string, string, string, string, string, number, string, number, string, string, string];
const rows = fixture.rows as unknown as Row[];
const candle = ([t, o, h, l, c, v, , qv, trades, , takerBuyQv]: Row): Candle =>
  ({ t, o: +o, h: +h, l: +l, c: +c, v: +v, qv: +qv, takerBuyQv: +takerBuyQv, trades, closed: true });
const all = rows.map(candle);

/**
 * `k` as it stood `part` of the way through. The recording has no ticks, so the path inside a candle is assumed: a quick
 * first extreme, then in a straight line to the other one and to the close, with the volume building up evenly.
 */
function formingAt(k: Candle, part: number): Candle {
  const [first, second] = k.c >= k.o ? [k.l, k.h] : [k.h, k.l];
  const path: [number, number][] = [[0, k.o], [0.04, first], [0.6, second], [1, k.c]];
  const i = path.findIndex(([at], j) => j > 0 && part <= at);
  const [[fromAt, from], [toAt, to]] = [path[i - 1], path[i]];
  const c = Number((from + ((to - from) * (part - fromAt)) / (toAt - fromAt)).toFixed(2));
  const seen = [...path.slice(0, i).map(([, price]) => price), c];
  return { ...k, h: Math.max(...seen), l: Math.min(...seen), c, v: k.v * part, qv: k.qv * part, takerBuyQv: k.takerBuyQv * part, closed: false };
}

/** The candles of a timeframe at `now`: 5m ones are thirds of the 15m candles, enough for a warm-up. */
function history(tf: TF | HtfTF, limit: number, now: number): Candle[] {
  if (tf === "1d") return [];
  const seen = all.filter((k) => k.t <= now).map((k) => (k.t + 15 * MIN > now ? formingAt(k, 0.01) : k));
  if (tf === "15m") return seen.slice(-limit);
  return seen.flatMap((k) => [0, 1, 2].map((i): Candle => (
    { ...k, t: k.t + i * 5 * MIN, qv: k.qv / 3, v: k.v / 3, closed: k.t + (i + 1) * 5 * MIN <= now }
  ))).filter((k) => k.t <= now).slice(-limit);
}

const wsKline = (k: Candle, tf: "5m" | "15m") => ({
  e: "kline", E: Date.now(), s: fixture.symbol,
  k: { t: k.t, i: tf, x: k.closed, n: k.trades, o: `${k.o}`, h: `${k.h}`, l: `${k.l}`, c: `${k.c}`, v: `${k.v}`, q: `${k.qv}`, Q: `${k.takerBuyQv}` },
});

test("acceptance: on the breakout-15m recording H01 comes before the breakout, H03 after its candle closes, each once and stored", async () => {
  const start = fixture.breakoutT + 30_000;
  vi.setSystemTime(start);
  const klines = new FakeWsServer();
  const market = new FakeWsServer();
  const journal = new HintJournal(openDb(":memory:"));
  const engine = new ScreenerEngine({
    ws: new WsManager({ baseUrl: "wss://fake.test", createSocket: market.createSocket, log }),
    loadListed: async () => [{ symbol: fixture.symbol, baseAsset: "BTC", tickSize: "0.10", pricePrecision: 2, onboardDate: 0 }],
    loadTickers: async () => [{ symbol: fixture.symbol, last: all.at(-5)!.c, change24hPct: 0, high24h: 0, low24h: 0, quoteVolume24h: 1e10 }],
    now: () => Date.now(), log, hintJournal: (hints) => journal.record(hints),
    breakout: new BreakoutScreener({
      ws: new WsManager<KlineRoute>({ baseUrl: "wss://fake.test", protocol: KLINE_PROTOCOL, createSocket: klines.createSocket, log }),
      loadKlines: async (_, tf, limit) => history(tf, limit, Date.now()),
      weightLimit: () => 2400, usedWeight1m: () => 0, log,
    }),
  });
  const hints: Hint[] = [];
  /** When the Breakout entered each state, as the page sees it. */
  const states: Record<string, number> = {};
  engine.onEvent((e) => {
    if (e.type === "hint") hints.push(...e.data.hints);
    if (e.type === "diff") for (const r of e.data.breakouts) states[r.state] ??= e.data.ts;
  });
  engine.start();
  await vi.advanceTimersByTimeAsync(10_000);
  const end = fixture.breakoutT + 4 * 15 * MIN - MIN;
  while (Date.now() < end) {
    const now = Date.now();
    for (const [tf, ms] of [["15m", 15 * MIN], ["5m", 5 * MIN]] as const) {
      // the candle that closed since the last push, then the forming one
      const t = Math.floor(now / ms) * ms;
      if (now - t < 10_000) klines.push("market", wsKline(history(tf, 2, now)[0], tf));
      const k15 = all.find((k) => k.t === Math.floor(now / (15 * MIN)) * 15 * MIN)!;
      klines.push("market", wsKline({ ...formingAt(k15, (now - k15.t) / (15 * MIN)), t }, tf));
    }
    await vi.advanceTimersByTimeAsync(10_000);
  }
  engine.stop();

  expect(hints.map((h) => h.ruleId)).toEqual(["H01", "H03"]);
  const [h01, h03] = hints;
  expect(h01.ts).toBeLessThan(states.breaking);
  expect(h01.candleTime).toBe(fixture.breakoutT);
  expect(h01.text).toMatch(/^Внимание! Возможен пробой вверх \(47998\.3, [\d.]+%\)$/);
  const candleClose = fixture.breakoutT + 15 * MIN;
  expect(h03.ts).toBeGreaterThanOrEqual(candleClose);
  expect(h03.ts).toBeLessThan(candleClose + MIN);
  expect(h03.candleTime).toBe(fixture.breakoutT); // the marker stands on the candle that broke out
  expect(h03.text).toMatch(/^Пробой подтверждён объёмом ×\d/);

  const stored = journal.recent();
  expect(stored).toHaveLength(2);
  expect(stored[1]).toEqual({
    id: h01.id, ts: h01.ts, symbol: "BTCUSDT", tf: "15m", ruleId: "H01", severity: "warning", eventId: h01.eventId, payload: h01.payload,
  });
});

const row = (over: Partial<BreakoutRow> = {}): BreakoutRow => ({
  id: "b1", symbol: "ETHUSDT", side: "short", state: "preparing", level: 2000, price: 2004, distPct: -0.2, distAtr: -0.3, rvol: 1.8,
  oiChg3Pct: null, strength: 71, overheated: false, since: 1, stateSince: 1, ...over,
});
const memo = { atr: 10, breakCandleT: null, confirmedAt: null, confirmRvol: null, failedAt: null, seenClosedT: 900_000 };
const signal = {} as Signal; // the `signal` event's business, not the Hint's
const impulse: ImpulseRow = { id: "i1", symbol: "SOLUSDT", side: "short", state: "active", m5Pct: -6.24, r5Pct: null, since: 1, tailSince: null, oiChg15mPct: null, rvol5m: null };

test("a Breakout's states give H01 / H02, H03, H04; «Пробивает» and the end give none", () => {
  const of = (over: Partial<BreakoutRow>) => breakoutHint({ type: "state", row: row(over), memo, signal }, 2_000_000);
  expect(of({})).toMatchObject({ ruleId: "H02", severity: "warning", tf: "15m", candleTime: 1_800_000, text: "Внимание! Возможен пробой вниз (2000, 0.2%)" });
  expect(of({ side: "long" })?.ruleId).toBe("H01");
  expect(of({ state: "breaking" })).toBeNull();
  expect(of({ state: "confirmed" })).toMatchObject({ ruleId: "H03", severity: "critical", candleTime: 900_000, text: "Пробой подтверждён объёмом ×1.8" });
  expect(of({ state: "failed" })).toMatchObject({ ruleId: "H04", text: "Ложный пробой 2000, осторожно с входом" });
  expect(breakoutHint({ type: "expired", row: row() }, 1)).toBeNull();
});

test("a new Impulse gives H05; its later changes give none", () => {
  expect(impulseHint({ type: "raised", row: impulse, signal }, 1_000_000)).toMatchObject({
    id: "H05:i1", ruleId: "H05", severity: "critical", tf: "5m", candleTime: 900_000, text: "Импульс -6.2% за 5 мин, риск отката",
  });
  expect(impulseHint({ type: "expired", row: impulse }, 1)).toBeNull();
});

test("a critical Hint holds while its Signal says the same", () => {
  const h03 = breakoutHint({ type: "state", row: row({ state: "confirmed" }), memo, signal }, 1)!;
  expect(derivedHolds(h03, [], [row({ state: "confirmed" })])).toBe(true);
  expect(derivedHolds(h03, [], [row({ state: "failed" })])).toBe(false);
  const h05 = impulseHint({ type: "raised", row: impulse, signal }, 1)!;
  expect(derivedHolds(h05, [{ ...impulse, state: "tail" }], [])).toBe(true);
  expect(derivedHolds(h05, [], [])).toBe(false);
});

const plan = {
  side: "short" as const, entry: 104.8, sl: 106.17, tp: [103.68, 102.95, 102.23] as [number, number, number], rrNet: [0.64, 1.12, 1.6] as [number, number, number],
  sizeQty: 6.6, sizeUsdt: 691, riskUsdt: 10, timeStopBars: 6, wideStop: true, anchorA: { t: 0, price: 99.9 }, anchorB: { t: 1, price: 106 },
  entryT: 960_000, atr: 0.67, costs: { feeBps: 10, spreadBps: 2, slippageBps: 2 },
};
const reversal = (over: Partial<ReversalRow> = {}): ReversalRow => ({
  id: "r1", ts: 1, symbol: "SOLUSDT", state: "exhaustion", e: 78.6, components: {}, reasons: [], calibrated: false, side: "short",
  a: plan.anchorA, b: plan.anchorB, level: 105.05, oneMinute: "ok", noData: [], since: 1, tp1At: null, history: null, ...over,
});
const changed = (row: ReversalRow) => ({ type: "state" as const, row, memo: {} as ReversalMemo });

test("a Reversal Setup gives H23 when its level is known, H24 with the plan, H25 when a new extreme takes the plan away", () => {
  const at = 1_000_000;
  expect(reversalHint({ type: "announce", row: reversal(), memo: {} as ReversalMemo }, at)).toMatchObject({
    id: "H23:r1:exhaustion", severity: "warning", tf: "5m", candleTime: 900_000, text: "Истощение роста: E 79, ждите слом структуры у 105.05",
  });
  expect(reversalHint({ type: "announce", row: reversal({ side: "long", level: null }), memo: {} as ReversalMemo }, at)!.text).toBe("Истощение падения: E 79, ждите слом структуры");
  // the 1m candle that closed at 960 s
  expect(reversalHint(changed(reversal({ state: "trigger", plan })), at)).toMatchObject({
    ruleId: "H24", severity: "info", tf: "1m", candleTime: 900_000, text: "Триггер шорта: вход 104.8, SL 106.17, TP1 103.68, R:R 0.6",
  });
  expect(reversalHint(changed(reversal({ state: "cancelled", plan, b: { t: 1, price: 106.2 } })), at)).toMatchObject({
    ruleId: "H25", severity: "warning", text: "План шорта отменён: новый экстремум 106.2",
  });
});

test("no Hint for a Setup that begins, waits in vain or whose plan runs out", () => {
  expect(reversalHint(changed(reversal({ state: "trendAlive" })), 1)).toBeNull();
  expect(reversalHint(changed(reversal()), 1)).toBeNull(); // H23 comes with `announce`
  expect(reversalHint(changed(reversal({ state: "cancelled" })), 1)).toBeNull();
  expect(reversalHint({ type: "ended", row: reversal({ state: "trigger", plan }), memo: {} as ReversalMemo, outcome: "tp3" }, 1)).toBeNull();
});

test("H24 is critical once the backtest has confirmed the module, and then holds as long as the Trigger", () => {
  const row = reversal({ state: "trigger", plan, calibrated: true });
  const h24 = reversalHint(changed(row), 1)!;
  expect(h24.severity).toBe("critical");
  expect(derivedHolds(h24, [], [], [row])).toBe(true);
  expect(derivedHolds(h24, [], [], [{ ...row, state: "cancelled" }])).toBe(false);
  expect(derivedHolds(h24, [], [], [])).toBe(false);
});

test("a plan that does not pay its costs is told without a sound, at the Trigger and at its «Отмена»", () => {
  const paid: ReversalPlan = { ...plan, rrNet: [1, 1.5, 2] };
  const sounds = (state: "trigger" | "cancelled", of: ReversalPlan, settings = {}) =>
    hintSounds(settings, reversalHint(changed(reversal({ state, plan: of })), 1)!);
  expect([sounds("trigger", plan), sounds("cancelled", plan)]).toEqual([false, false]);
  expect([sounds("trigger", paid), sounds("cancelled", paid)]).toEqual([true, true]);
  expect(sounds("trigger", { ...paid, rrNet: [1, 1.49, 2] })).toBe(false);
  // the trader's own switch still rules
  expect(sounds("trigger", paid, { H24: { enabled: true, sound: false, minSeverity: "info" } })).toBe(false);
});
