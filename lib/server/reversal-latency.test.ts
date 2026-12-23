import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { openDb } from "@/lib/db/open";
import { atr5 } from "@/lib/reversal/leg";
import type { ReversalEvent, ReversalRow } from "@/lib/reversal/events";
import { ReversalJournal } from "@/lib/reversal/journal";
import { ON_DEMAND_PROTOCOL, type OnDemandRoute } from "@/lib/reversal/one-minute-feed";
import { ReversalEngine } from "@/lib/reversal/reversal-engine";
import { candlesAt, MIN, priceAt, PUMP_AT } from "@/lib/reversal/testing/pump-fade";
import { BreakoutScreener, KLINE_PROTOCOL, type KlineRoute } from "@/lib/screener/breakout-screener";
import { ScreenerEngine } from "@/lib/screener/engine";
import type { Candle, Hint, HtfTF, TF } from "@/lib/types";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import { createStreamResponse } from "./stream";
import { collectSse } from "./testing/collect-sse";

// Ticket 37 acceptance: the pump-and-fade fixture goes through the real WsManagers, screener, ReversalEngine and
// `/api/stream`. The symbol is only in Focus: its turnover is too small for the Universe.

const SYMBOL = "PUMPUSDT";
const DAY = 86_400_000;
const log = { info: vi.fn(), warn: vi.fn() };
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const TF_MIN = { "1m": 1, "5m": 5, "15m": 15 } as const;

function history(tf: TF | HtfTF, limit: number): Candle[] {
  if (tf === "1d") {
    // yesterday's High is 106.10, right above the top of the pump
    const today = Math.floor(Date.now() / DAY) * DAY;
    return Array.from({ length: 30 }, (_, i): Candle => {
      const t = today - (29 - i) * DAY;
      return { t, o: 100, h: i === 28 ? 106.1 : 101, l: 99, c: 100, v: 1, qv: 1e6, takerBuyQv: 5e5, trades: 1, closed: i < 29 };
    });
  }
  const { closed, forming } = candlesAt(Date.now(), TF_MIN[tf as keyof typeof TF_MIN], limit);
  return forming ? [...closed.slice(1), forming] : closed;
}

/** BTC stands still. */
const still = (k: Candle): Candle => ({ ...k, o: 100_000, h: 100_050, l: 99_950, c: 100_000 });

const kline = (tf: keyof typeof TF_MIN, k: Candle, symbol = SYMBOL) => ({
  e: "kline", E: Date.now(), s: symbol,
  k: { t: k.t, i: tf, x: k.closed, n: k.trades, o: `${k.o}`, h: `${k.h}`, l: `${k.l}`, c: `${k.c}`, v: `${k.v}`, q: `${k.qv}`, Q: `${k.takerBuyQv}` },
});

/** The server half a minute after the Trigger, and what a page has heard since the pump began. */
async function atTrigger() {
  vi.setSystemTime(PUMP_AT - 2 * MIN + 200);
  const [market, klines, onDemand] = [new FakeWsServer(), new FakeWsServer(), new FakeWsServer()];
  const baseUrl = "wss://fake.test";
  const loadKlines = async (symbol: string, tf: TF | HtfTF, limit: number) => (symbol === "BTCUSDT" ? history(tf, limit).map(still) : history(tf, limit));
  const journal = new ReversalJournal(openDb(":memory:"));
  const stored: Hint[] = [];
  const engine = new ScreenerEngine({
    ws: new WsManager({ baseUrl, createSocket: market.createSocket, log }), now: () => Date.now(), log,
    loadListed: async () => [SYMBOL, "BTCUSDT"].map((symbol) => ({ symbol, baseAsset: symbol, tickSize: "0.01", pricePrecision: 2, onboardDate: 0 })),
    loadTickers: async () => [{ symbol: SYMBOL, last: 100, change24hPct: 0, high24h: 100, low24h: 100, quoteVolume24h: 5e6 }, { symbol: "BTCUSDT", last: 100_000, change24hPct: 0, high24h: 100_000, low24h: 100_000, quoteVolume24h: 5e9 }],
    hintJournal: (hints) => stored.push(...hints),
    focus: () => [SYMBOL, "GONEUSDT"],
    breakout: new BreakoutScreener({
      ws: new WsManager<KlineRoute>({ baseUrl, protocol: KLINE_PROTOCOL, createSocket: klines.createSocket, log }),
      loadKlines, weightLimit: () => 2400, usedWeight1m: () => 0, log,
    }),
    reversal: new ReversalEngine({
      ws: new WsManager<OnDemandRoute>({ baseUrl, protocol: ON_DEMAND_PROTOCOL, createSocket: onDemand.createSocket, log }),
      loadKlines, oiChangePct: () => null, spreadBps: () => 2, funding8hPct: () => null, riskUsdt: () => 10, takerFeeBps: () => 5, weights: () => DEFAULTS.reversal.weights, planHistory: () => null, now: () => Date.now(),
      journal: (entries) => journal.record(entries), log,
    }),
  });
  engine.start();
  const { seen, cancel } = collectSse(createStreamResponse({ engine, signal: new AbortController().signal }));
  const minuteOf = (ms: number) => (ms - PUMP_AT) / MIN;

  while (Date.now() < PUMP_AT + 24.5 * MIN) {
    const now = Date.now();
    const price = `${priceAt(now)}`;
    market.push("market", [
      { e: "24hrMiniTicker", E: now, s: SYMBOL, c: price, o: "100", h: "106", l: "99", v: "1", q: "5000000" },
      { e: "24hrMiniTicker", E: now, s: "BTCUSDT", c: "100000", o: "100000", h: "100000", l: "100000", v: "1", q: "5000000000" },
    ]);
    for (const [server, tfs] of [[klines, ["5m", "15m"]], [onDemand, ["1m"]]] as const) {
      for (const tf of tfs) {
        const { closed, forming } = candlesAt(now, TF_MIN[tf], 1);
        const news = [...(now - closed[0].t - TF_MIN[tf] * MIN < 1000 ? closed : []), ...(forming ? [forming] : [])];
        for (const k of news) {
          server.push("market", kline(tf, k));
          server.push("market", kline(tf, still(k), "BTCUSDT"));
        }
      }
    }
    await vi.advanceTimersByTimeAsync(1000);
  }

  /** A trade right after a tick of the server: it does not wait for the next one. */
  const trade = async (price: number) => {
    await vi.advanceTimersByTimeAsync(100);
    const at = Date.now();
    onDemand.push("market", { e: "aggTrade", E: at, s: SYMBOL, a: 1, p: `${price}`, q: "1", f: 1, l: 1, T: at, m: false });
    await vi.advanceTimersByTimeAsync(0);
    return at;
  };
  const stop = () => {
    engine.stop();
    cancel();
  };
  return { engine, journal, onDemand, seen, stored, minuteOf, trade, stop };
}

test("acceptance: the states come at the right minutes with the plan, and a new high cancels it within a second", async () => {
  const { engine, journal, onDemand, seen, stored, minuteOf, trade, stop } = await atTrigger();
  const reversals = () => seen.filter((e) => e.event === "reversal").map((e) => ({ at: e.at, row: (e.data as ReversalEvent).rows[0] }));
  const firstOf = (state: ReversalRow["state"]) => reversals().find((e) => e.row?.state === state)!;
  // the leg is 3·ATR₅ in the first seconds of the second 5m candle; the candle after the top closes at 20:00; the 1m close
  // that breaks 105.05 comes at 24:00
  for (const [state, minute] of [["trendAlive", 5], ["exhaustion", 20], ["trigger", 24]] as const) {
    expect(minuteOf(firstOf(state).at), state).toBeGreaterThanOrEqual(minute);
    expect(minuteOf(firstOf(state).at), state).toBeLessThan(minute + 0.1);
  }
  // 7 minutes after the start BTC's change over 15 minutes comes from its candles
  expect(firstOf("trendAlive").row.noData).not.toContain("btc");
  const { row } = firstOf("trigger");
  const atr = atr5(candlesAt(PUMP_AT + 24 * MIN, 5, 300).closed)!;
  expect(row).toMatchObject({ symbol: SYMBOL, side: "short", level: 105.05, noData: ["oiFunding"], plan: { entry: 104.8, riskUsdt: 10 } });
  expect(row.components.level).toBe(1); // yesterday's High, though the symbol is not in the Universe
  expect(Math.abs(row.plan!.sl - (106 + 0.25 * atr))).toBeLessThanOrEqual(0.01);
  expect(row.plan!.tp.map((p) => Number(p.toFixed(2)))).toEqual([103.68, 102.95, 102.23]);
  expect(onDemand.subscriptionsOf("market")).toEqual(["pumpusdt@aggTrade", "pumpusdt@kline_1m"]);

  const high = Number((106 + 0.2 * atr + 0.01).toFixed(2));
  const tradeAt = await trade(high);
  const cancelled = firstOf("cancelled");
  expect(cancelled.at - tradeAt).toBeLessThanOrEqual(1000);
  expect(cancelled.row.b.price).toBe(high);

  await vi.advanceTimersByTimeAsync(1000);
  const hints = seen.filter((e) => e.event === "hint").flatMap((e) => (e.data as { hints: Hint[] }).hints).filter((h) => /H2[345]/.test(h.ruleId));
  expect(hints.map((h) => [h.ruleId, h.severity, h.text])).toEqual([
    ["H23", "warning", `Истощение роста: E ${Math.round(firstOf("exhaustion").row.e)}, ждите слом структуры у 105.05`],
    ["H24", "info", "Триггер шорта: вход 104.8, SL 106.17, TP1 103.68, R:R 0.6"],
    ["H25", "warning", `План шорта отменён: новый экстремум ${high}`],
  ]);
  expect(stored.filter((h) => /H2[345]/.test(h.ruleId))).toHaveLength(3);
  expect(engine.snapshot().reversals).toEqual([expect.objectContaining({ symbol: SYMBOL, state: "cancelled" })]);
  expect(journal.latest(0)).toEqual([expect.objectContaining({ symbol: SYMBOL, state: "cancelled" })]);
  stop();
});

test("TP1 and the reason a plan ended reach the page at the trade; the reason goes after 5 minutes", async () => {
  const { engine, seen, trade, stop } = await atTrigger();
  const events = () => seen.filter((e) => e.event === "reversal").map((e) => e.data as ReversalEvent);
  const tp1At = await trade(103.6);
  expect(events().at(-1)!.rows).toEqual([expect.objectContaining({ state: "trigger", tp1At })]);
  const endedAt = await trade(104.7);
  const ended = [expect.objectContaining({ symbol: SYMBOL, outcome: "breakEven", ts: endedAt })];
  expect(events().at(-1)).toMatchObject({ removed: [SYMBOL], endedPlans: ended });
  expect(engine.snapshot().endedPlans).toEqual(ended);

  await vi.advanceTimersByTimeAsync(5 * MIN + 1000);
  // nothing else changed in that second, and it is sent all the same
  expect(events().at(-1)).toMatchObject({ rows: [], removed: [], endedPlans: [] });
  expect(engine.snapshot().endedPlans).toEqual([]);
  stop();
});
