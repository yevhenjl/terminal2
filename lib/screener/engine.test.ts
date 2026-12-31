import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolInfo } from "@/lib/exchange/binance/symbols";
import type { Ticker24h } from "@/lib/exchange/binance/tickers";
import Database from "better-sqlite3";
import { migrate } from "@/lib/db/migrate";
import { HintJournal } from "@/lib/hints/journal";
import { LiquidationStore } from "@/lib/liquidations/store";
import { LiquidationTracker } from "@/lib/liquidations/tracker";
import { FakeWsServer } from "@/lib/ws/testing/fake-ws-server";
import { WsManager } from "@/lib/ws/ws-manager";
import type { JournalEntry } from "@/lib/signals/journal";
import type { Candle } from "@/lib/types";
import type { TickersEvent } from "./events";
import type { BreakoutEvent } from "./breakout";
import type { BreakoutScreener } from "./breakout-screener";
import type { RatingContext, RatingEngine } from "@/lib/rating/rating-engine";
import { ScreenerEngine, type EngineEvent } from "./engine";
import type { ReversalEngine, ReversalStep } from "@/lib/reversal/reversal-engine";

const quietLog = { info: vi.fn(), warn: vi.fn() };
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const info = (symbol: string): SymbolInfo => ({ symbol, baseAsset: symbol.replace("USDT", ""), tickSize: "0.01", pricePrecision: 2 });
const mini = (symbol: string, last: number, open = last, quoteVolume = 50_000_000) => ({
  e: "24hrMiniTicker", E: Date.now(), s: symbol, c: String(last), o: String(open), h: String(Math.max(open, last)), l: String(Math.min(open, last)), q: String(quoteVolume),
});

let server: FakeWsServer;
let clockOffsetMs: number;

function setup(over: { listed?: () => Promise<SymbolInfo[]>; tickers?: () => Promise<Ticker24h[]> } = {}) {
  const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
  const loadListed = vi.fn(over.listed ?? (async () => [info("BTCUSDT"), info("ETHUSDT")]));
  const loadTickers = vi.fn(over.tickers ?? (async () => []));
  const engine = new ScreenerEngine({
    ws, loadListed, loadTickers, now: () => Date.now() + clockOffsetMs, log: quietLog,
  });
  const events: TickersEvent[] = [];
  engine.onTickers((e) => events.push(e));
  return { engine, ws, loadListed, loadTickers, events };
}
const frame = (...items: ReturnType<typeof mini>[]) => server.push("market", items);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  server = new FakeWsServer();
  clockOffsetMs = 0;
  quietLog.warn.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("ScreenerEngine", () => {
  test("a Setup's row is published before the Hints of it: the Telegram advice takes its reasons from it", async () => {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    const breakout = {
      start: () => {}, stop: () => {}, follow: () => {}, refreshUniverse: () => {}, tick: () => [], candles5m: () => null,
      members: () => new Set<string>(), rows: () => [], warmup: () => ({ ready: 0, total: 0 }), rvol5m: () => null,
    } as unknown as BreakoutScreener;
    // the step of a second: an H24 arises only there, `onPrice` judges plans already in «Триггер»
    let step: ReversalStep | null = { event: { ts: 1, rows: [{}], removed: [] }, hints: [{ id: "h" }] } as unknown as ReversalStep;
    const reversal = {
      start: () => {}, stop: () => {}, listen: () => {}, rows: () => [], endedPlans: () => [], onPrice: () => {},
      tick: () => { const now = step; step = null; return now; },
    } as unknown as ReversalEngine;
    const engine = new ScreenerEngine({ ws, loadListed: async () => [], loadTickers: async () => [], now: () => Date.now(), log: quietLog, breakout, reversal });
    const types: string[] = [];
    engine.onEvent((e) => { if (e.type === "reversal" || e.type === "hint") types.push(e.type); });
    engine.start();
    await advance(1000);
    expect(types).toEqual(["reversal", "hint"]);
    engine.stop();
  });

  test("subscribes to !miniTicker@arr once, however often it is started", async () => {
    const { engine, loadListed } = setup();
    engine.start();
    engine.start();
    await advance(100);
    expect(server.subscriptionsOf("market")).toEqual(["!miniTicker@arr"]);
    expect(server.live).toHaveLength(1);
    expect(loadListed).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  test("while the prices come too late, every `tickers` and the `snapshot` say by how much", async () => {
    const ws = new WsManager({
      baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog, lagOf: (m) => Date.now() - (m as { E: number }[])[0].E,
    });
    const engine = new ScreenerEngine({ ws, loadListed: async () => [info("BTCUSDT")], loadTickers: async () => [], now: () => Date.now(), log: quietLog });
    const events: TickersEvent[] = [];
    engine.onTickers((e) => events.push(e));
    engine.start();
    await advance(100);
    frame({ ...mini("BTCUSDT", 100), E: Date.now() - 400 });
    await advance(1000);
    expect(events.at(-1)).not.toHaveProperty("lateMs");
    expect(engine.snapshot()).not.toHaveProperty("lateMs");
    frame({ ...mini("BTCUSDT", 101), E: Date.now() - 20_000 });
    await advance(1000);
    expect(events.at(-1)!.lateMs).toBeGreaterThanOrEqual(20_000);
    expect(engine.snapshot().lateMs).toBeGreaterThanOrEqual(20_000);
    // once told, until the prices are clearly on time again: a lag around the limit does not blink
    frame({ ...mini("BTCUSDT", 101), E: Date.now() - 3500 });
    await advance(1000);
    expect(events.at(-1)).toHaveProperty("lateMs");
    frame({ ...mini("BTCUSDT", 101), E: Date.now() - 400 });
    await advance(1000);
    expect(events.at(-1)).not.toHaveProperty("lateMs");
    engine.stop();
  });

  test.each([0, 60])("a steady rise below 5% in 5 minutes stays one when prices %i s late come on time again", async (lagSec) => {
    const ws = new WsManager({
      baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog, lagOf: (m) => Date.now() - (m as { E: number }[])[0].E,
    });
    const engine = new ScreenerEngine({ ws, loadListed: async () => [info("BTCUSDT")], loadTickers: async () => [], now: () => Date.now(), log: quietLog });
    engine.start();
    await advance(100);
    const t0 = Date.now();
    // 0.92% a minute: 4.7% in 5 minutes, 5.6% in 6
    const priceAt = (t: number) => 100 * 1.0092 ** ((t - t0) / 60_000);
    const run = async (seconds: number, lagMs: number) => {
      for (let i = 0; i < seconds; i++) {
        frame({ ...mini("BTCUSDT", priceAt(Date.now() - lagMs)), E: Date.now() - lagMs });
        await advance(1000);
      }
    };
    await run(400, 300);
    for (let lag = 0; lag < lagSec; lag += 0.5) await run(1, lag * 1000);
    // the replacement of the connection is left out: `retrySec` can let a lag grow this far
    await run(400, 300);
    expect(engine.snapshot().impulses).toEqual([]);
    engine.stop();
  });

  test("a liquidation reaches the listeners as `liquidations` within a second, once", async () => {
    const db = new Database(":memory:");
    migrate(db);
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    const engine = new ScreenerEngine({
      ws, loadListed: async () => [], loadTickers: async () => [], now: () => Date.now(), log: quietLog,
      liquidations: new LiquidationTracker({ ws, store: () => new LiquidationStore(db), log: quietLog }),
    });
    const events: EngineEvent[] = [];
    engine.onEvent((e) => events.push(e));
    engine.start();
    await advance(100);
    expect(server.subscriptionsOf("market")).toContain("!forceOrder@arr");
    const T = Date.now();
    server.push("market", { e: "forceOrder", E: T, o: { s: "BTCUSDT", S: "SELL", q: "2", ap: "45000", z: "2", T } });
    await advance(3000);
    expect(events.flatMap((e) => (e.type === "liquidations" ? [e.data.rows] : []))).toEqual([
      [{ symbol: "BTCUSDT", t: Math.floor(T / 60_000) * 60_000, side: "long", usdt: 90_000, count: 1 }],
    ]);
    engine.stop();
    expect(server.subscriptionsOf("market")).not.toContain("!forceOrder@arr");
  });

  test("the Hints of one second go in one `hint` event: a burst must not cut a client off for unread events", async () => {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    const hintJournal = vi.fn();
    const engine = new ScreenerEngine({
      ws, loadListed: async () => [info("BTCUSDT"), info("ETHUSDT")], loadTickers: async () => [], now: () => Date.now(), log: quietLog, hintJournal,
    });
    const events: EngineEvent[] = [];
    engine.onEvent((e) => events.push(e));
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100), mini("ETHUSDT", 100));
    await advance(300_000);
    frame(mini("BTCUSDT", 107), mini("ETHUSDT", 93));
    await advance(3000);
    const sent = events.flatMap((e) => (e.type === "hint" ? [e.data.hints.map((h) => `${h.ruleId} ${h.symbol} ${h.payload.side}`).sort()] : []));
    expect(sent).toEqual([["H05 BTCUSDT long", "H05 ETHUSDT short"]]);
    expect(hintJournal).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  test("lists only the listed symbols: TradFi, stablecoins and quarterlies never get a row", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100), mini("USDCUSDT", 1), mini("XAUUSDT", 3000));
    await advance(1000);
    expect(engine.snapshot().tickers.map((t) => t.symbol)).toEqual(["BTCUSDT"]);
    engine.stop();
  });

  test("a row carries last price, 24h change from the 24h open, and 24h turnover", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 110, 100, 123_456_789));
    await advance(1000);
    expect(engine.snapshot().tickers).toEqual([
      { symbol: "BTCUSDT", last: 110, change5mPct: null, change24hPct: 10, quoteVolume24h: 123_456_789 },
    ]);
    engine.stop();
  });

  test("before the first miniTicker frame the rows come from the 24h tickers", async () => {
    const { engine } = setup({
      tickers: async () => [{ symbol: "ETHUSDT", last: 2000, change24hPct: -1.5, high24h: 2050, low24h: 1990, quoteVolume24h: 9e8 }],
    });
    engine.start();
    await advance(100);
    expect(engine.snapshot().tickers).toEqual([
      { symbol: "ETHUSDT", last: 2000, change5mPct: null, change24hPct: -1.5, quoteVolume24h: 9e8 },
    ]);
    engine.stop();
  });

  test("«Монеты в игре»: by 24h high / low whatever the side, with funding, every 5 s and in the snapshot", async () => {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    let loadTickers: () => Promise<Ticker24h[]> = async () => { throw new Error("offline"); };
    const engine = new ScreenerEngine({
      ws, loadListed: async () => [info("BTCUSDT"), info("UPUSDT"), info("DOWNUSDT")], loadTickers: () => loadTickers(), now: () => Date.now(), log: quietLog,
      funding8hPct: (symbol) => (symbol === "DOWNUSDT" ? -0.4 : null),
    });
    const events: EngineEvent[] = [];
    engine.onEvent((e) => events.push(e));
    const sent = () => events.flatMap((e) => (e.type === "inPlay" ? [e.data.rows.map((r) => r.symbol)] : []));
    engine.start();
    await advance(100);
    frame(mini("UPUSDT", 130, 100), mini("XAUUSDT", 9000, 3000));
    await advance(3000);
    expect(sent()).toEqual([]); // the 24h numbers of the whole market are not there yet: no top of the few seen so far
    expect(engine.snapshot().inPlay).toBeNull();

    loadTickers = async () => [
      { symbol: "BTCUSDT", last: 100, change24hPct: 0, high24h: 101, low24h: 99, quoteVolume24h: 9e9 },
      { symbol: "UPUSDT", last: 1, change24hPct: 0, high24h: 1, low24h: 1, quoteVolume24h: 9e9 }, // the stream is newer
    ];
    await advance(6000);
    expect(sent()[0]).toEqual(["UPUSDT", "BTCUSDT"]);
    frame(mini("DOWNUSDT", 60, 100));
    await advance(5000);
    expect(sent().at(-1)).toEqual(["DOWNUSDT", "UPUSDT", "BTCUSDT"]);
    expect(engine.snapshot().inPlay?.rows[0]).toEqual({
      symbol: "DOWNUSDT", rangePct: expect.closeTo(66.67, 2), high24h: 100, low24h: 60, quoteVolume24h: 50_000_000, funding8hPct: -0.4,
    });
    const before = sent().length;
    await advance(10_000);
    expect(sent()).toHaveLength(before + 2);
    engine.stop();
  });

  describe("«Просыпаются»", () => {
    const usual = 30_000;
    /** 1m candles of the last hour, `perMin` a minute. */
    const lastHour = (perMin: number) => Array.from({ length: 61 }, (_, i): Candle => ({
      t: (Math.floor(Date.now() / 60_000) - 60 + i) * 60_000, o: 100, h: 100, l: 100, c: 100, v: 0, takerBuyQv: 0, trades: 1, closed: i < 60, qv: i < 60 ? perMin : 0,
    }));
    const tick = (symbol: string, last: number, turnover: number) => ({ ...mini(symbol, last, 100, turnover), h: "110", l: "100" });

    function wakingSetup(perMin: Record<string, number>, over: Partial<ConstructorParameters<typeof ScreenerEngine>[0]> = {}) {
      const symbols = Object.keys(perMin);
      const loadColdStart = vi.fn(async (symbol: string) => lastHour(perMin[symbol]));
      const engine = new ScreenerEngine({
        ws: new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog }), now: () => Date.now(), log: quietLog, loadColdStart,
        loadListed: async () => symbols.map(info),
        loadTickers: async () => symbols.map((symbol) => ({ symbol, last: 100, change24hPct: 1, high24h: 110, low24h: 100, quoteVolume24h: 2e6 })),
        hourlyTurnover: (_symbol, from, hours) => ({ t0: from, q: Array.from({ length: hours }, () => usual) }),
        ...over,
      });
      const events: EngineEvent[] = [];
      engine.onEvent((e) => events.push(e));
      const woke = () => events.flatMap((e) => (e.type === "wokeUp" ? e.data.rows.map((r) => r.symbol) : []));
      const shown = () => engine.snapshot().waking?.rows.map((r) => [r.symbol, Math.round(r.times)]);
      return { engine, events, woke, shown, loadColdStart };
    }

    test("the last hour of every coin soon after a start, then by the stream; the chat hears of a coin that wakes up later", async () => {
      const { engine, woke, shown, loadColdStart } = wakingSetup({ EARLYUSDT: 20_000, QUIETUSDT: 500, XAUTUSDT: 90_000 }, {
        pumpHabit: (symbol) => (symbol === "QUIETUSDT" ? { pumps: 26, strong: true } : null), oiChange15m: () => 3.456,
      });
      engine.start();
      await advance(100);
      frame(tick("EARLYUSDT", 100, 2e6), tick("QUIETUSDT", 105, 2e6), tick("XAUTUSDT", 100, 9e9));
      await advance(3000);
      expect(engine.snapshot().waking).toMatchObject({ rows: [], known: 0, total: 2 }); // not «nobody is awake»: nothing is known yet
      await advance(7000);
      // also coins below the floors of the Impulse; gold is no coin of the list
      expect(loadColdStart.mock.calls.map((c) => c[0]).sort()).toEqual(["EARLYUSDT", "QUIETUSDT"]);
      expect(shown()).toEqual([["EARLYUSDT", 40]]);
      expect(engine.snapshot().waking).toMatchObject({ known: 2, total: 2 });
      expect(woke()).toEqual([]); // it was awake before the server looked

      frame(tick("QUIETUSDT", 105, 2e6 + 400_000));
      await advance(5000);
      expect(engine.snapshot().waking?.rows[0]).toMatchObject({ symbol: "QUIETUSDT", pumps: 26, strong: true, change24hPct: 5, rangePct: expect.closeTo(10, 6), oiChg15mPct: 3.46 });
      expect(woke()).toEqual(["QUIETUSDT"]);
      engine.stop();
    });

    test("after a gap in the stream the last hour is loaded again, of each coin when it trades again", async () => {
      const perMin = { AUSDT: 500, BUSDT: 500 };
      const { engine, shown, loadColdStart } = wakingSetup(perMin);
      engine.start();
      await advance(100);
      frame(tick("AUSDT", 100, 2e6), tick("BUSDT", 100, 2e6));
      await advance(10_000);
      expect(loadColdStart).toHaveBeenCalledTimes(2);
      await advance(600_000); // nothing comes
      perMin.AUSDT = 20_000;
      perMin.BUSDT = 20_000;
      frame(tick("AUSDT", 101, 3e6));
      await advance(10_000);
      expect(loadColdStart.mock.calls.slice(2).map((c) => c[0])).toEqual(["AUSDT"]);
      expect(shown()).toEqual([["AUSDT", 40]]);
      frame(tick("AUSDT", 101, 3e6), tick("BUSDT", 101, 3e6));
      await advance(10_000);
      expect(shown()).toEqual([["AUSDT", 40], ["BUSDT", 40]]);
      engine.stop();
    });

    test("a coin that stopped trading leaves the list: its frozen 24 h would show yesterday's hour as today's", async () => {
      const { engine, shown } = wakingSetup({ AUSDT: 500, HALTUSDT: 20_000 });
      engine.start();
      await advance(100);
      frame(tick("AUSDT", 100, 2e6), tick("HALTUSDT", 100, 2e6));
      await advance(10_000);
      expect(shown()).toEqual([["HALTUSDT", 40]]);
      for (let i = 0; i < 40; i++) {
        frame(tick("AUSDT", 100, 2e6 + i));
        await advance(8000);
      }
      expect(shown()).toEqual([]);
      engine.stop();
    });

    describe("with 1.5M traded yesterday in the minute from 08:05", () => {
      // the clock of these tests starts at 08:00:00 UTC
      const start = 1_800_000_000_000;
      const burst = start - 24 * 3_600_000 + 5 * 60_000;
      const hourOf = (t: number) => Math.floor(t / 3_600_000) * 3_600_000;
      const over = {
        pumpHabit: () => ({ pumps: 26, strong: true }),
        hourlyTurnover: (_symbol: string, from: number, hours: number) => ({
          t0: from, q: Array.from({ length: hours }, (_, i) => usual + (from + i * 3_600_000 === hourOf(burst) ? 1.5e6 : 0)),
        }),
        loadHourMinutes: async (_symbol: string, from: number) => Array.from({ length: 60 }, (_, i): Candle => ({
          t: from + i * 60_000, o: 100, h: 100, l: 100, c: 100, v: 0, takerBuyQv: 0, trades: 1, closed: true, qv: 500 + (from + i * 60_000 === burst ? 1.5e6 : 0),
        })),
      };

      test("a coin is dated by the event of its last tick, not by its arrival or by the clock: the burst does not come back", async () => {
        const { engine, woke, shown } = wakingSetup({ AUSDT: 500, BUSDT: 500 }, over);
        engine.start();
        await advance(100);
        for (let i = 0; i < 44; i++) {
          frame(tick("AUSDT", 100, 3.5e6), tick("BUSDT", 100, 3.5e6));
          await advance(8000);
        }
        await advance(start + 6 * 60_000 + 300 - Date.now());
        frame({ ...tick("AUSDT", 100, 3.5e6), E: Date.now() - 500 }, tick("BUSDT", 100, 2e6)); // AUSDT's is of 08:05:59.8
        for (let i = 0; i < 4; i++) {
          await advance(5000);
          expect(shown()).toEqual([]);
          frame(tick("BUSDT", 100, 2e6));
        }
        expect(engine.snapshot().waking).toMatchObject({ known: 2, total: 2 });
        expect(woke()).toEqual([]);
        engine.stop();
      });

      test("the candles of a start are joined with the turnover of the coin's last trade, by both ways they are asked for", async () => {
        vi.setSystemTime(start + 5 * 60_000 + 58_000);
        const asked = new Set<string>();
        // each coin's first answer comes when the burst has just left the 24 h, a second one never
        const loadColdStart = (symbol: string) => new Promise<Candle[]>((resolve) => {
          if (!asked.has(symbol)) setTimeout(() => resolve(lastHour(20_000)), 5000);
          asked.add(symbol);
        });
        const { engine, shown } = wakingSetup({ LARGEUSDT: 0, SMALLUSDT: 0 }, {
          ...over, loadColdStart,
          loadTickers: async () => [["LARGEUSDT", 9e6], ["SMALLUSDT", 2.5e6]].map(([symbol, q]) => ({
            symbol: String(symbol), last: 100, change24hPct: 1, high24h: 110, low24h: 100, quoteVolume24h: Number(q),
          })),
        });
        engine.start();
        await advance(1000);
        frame(tick("LARGEUSDT", 100, 9e6), tick("SMALLUSDT", 100, 2.5e6)); // of 08:05:59
        for (let i = 0; i < 4; i++) {
          await advance(5000);
          frame(tick("OTHERUSDT", 100, 1e6)); // the stream runs, the two do not trade
        }
        expect(asked).toEqual(new Set(["LARGEUSDT", "SMALLUSDT"]));
        frame(tick("LARGEUSDT", 100, 7.5e6), tick("SMALLUSDT", 100, 1e6));
        await advance(10_000);
        expect(shown()?.sort()).toEqual([["LARGEUSDT", 40], ["SMALLUSDT", 40]]);
        engine.stop();
      });

      test("after a gap in the stream nobody is told of a coin before it trades again", async () => {
        const { engine, woke, shown } = wakingSetup({ AUSDT: 500, BUSDT: 500 }, over);
        engine.start();
        await advance(100);
        frame(tick("AUSDT", 100, 3.5e6), tick("BUSDT", 100, 3.5e6));
        await advance(10_000);
        expect(engine.snapshot().waking).toMatchObject({ known: 2 });
        await advance(30 * 60_000); // nothing comes, and the burst leaves the 24 h
        for (let i = 0; i < 3; i++) {
          frame(tick("BUSDT", 100, 2e6));
          await advance(5000);
          expect(shown()).toEqual([]);
        }
        expect(woke()).toEqual([]);
        engine.stop();
      });
    });

    test("candles of the start that come during a gap in the stream are not joined with the turnover from before it", async () => {
      const answers: ((perMin: number) => void)[] = [];
      const loadColdStart = vi.fn(() => new Promise<Candle[]>((resolve) => { answers.push((perMin) => resolve(lastHour(perMin))); }));
      const { engine, shown } = wakingSetup({ AUSDT: 0 }, {
        loadColdStart, loadTickers: async () => [{ symbol: "AUSDT", last: 100, change24hPct: 1, high24h: 110, low24h: 100, quoteVolume24h: 9e6 }],
      });
      engine.start();
      await advance(100);
      frame(tick("AUSDT", 100, 9e6));
      await advance(60_000);
      frame(tick("OTHERUSDT", 100, 1e6)); // the stream is back, AUSDT has not traded since
      answers[0](10_000); // 600K, the trades of the gap among them
      await advance(5000);
      frame(tick("AUSDT", 100, 9.6e6), tick("OTHERUSDT", 100, 1e6)); // the same 600K
      await advance(10_000);
      expect(engine.snapshot().waking).toMatchObject({ rows: [], known: 0 });
      answers[1](10_000);
      await advance(5000);
      expect(shown()).toEqual([["AUSDT", 20]]);
      engine.stop();
    });

    test("another error is logged while the first one goes on, the same of another coin is not", async () => {
      let error: (symbol: string) => Error | null = () => new Error("row unreadable");
      const { engine } = wakingSetup({ AUSDT: 500, BUSDT: 500 }, {
        hourlyTurnover: (symbol, from, hours) => {
          const failure = error(symbol);
          if (failure) throw failure;
          return { t0: from, q: Array.from({ length: hours }, () => usual) };
        },
      });
      const warned = () => quietLog.warn.mock.calls.filter(([m]) => m === "screener: waking coins incomplete").map(([, o]) => (o as { error: string }).error);
      const run = async (minutes: number) => {
        for (let i = 0; i < minutes * 6; i++) {
          frame(tick("AUSDT", 100, 2e6), tick("BUSDT", 100, 2e6));
          await advance(10_000);
        }
      };
      engine.start();
      await advance(100);
      await run(3);
      expect(warned()).toEqual(["Error: row unreadable"]);
      error = (symbol) => new Error(`klines ${symbol} answered 500`);
      await run(3);
      expect(warned()).toEqual(["Error: row unreadable", "Error: klines AUSDT answered 500"]);
      engine.stop();
    });

    test("an outage of the database is logged once, however long it takes, and the next one again", async () => {
      let broken = true;
      const { engine } = wakingSetup({ AUSDT: 500, BUSDT: 500 }, {
        hourlyTurnover: (symbol, from, hours) => {
          if (broken && symbol === "AUSDT") throw new Error("unreadable");
          return { t0: from, q: Array.from({ length: hours }, () => usual) };
        },
      });
      const warned = () => quietLog.warn.mock.calls.filter(([m]) => m === "screener: waking coins incomplete").length;
      const run = async (minutes: number) => {
        for (let i = 0; i < minutes * 6; i++) {
          frame(tick("AUSDT", 100, 2e6), tick("BUSDT", 100, 2e6));
          await advance(10_000);
        }
      };
      engine.start();
      await advance(100);
      await run(12);
      expect(warned()).toBe(1);
      broken = false;
      await run(20);
      expect(warned()).toBe(1);
      broken = true;
      await run(12);
      expect(warned()).toBe(2);
      engine.stop();
    });

    test("a database that cannot be read costs this list only: the Impulse of the cold start is there", async () => {
      const rise = async () => lastHour(0).map((c, i) => ({ ...c, c: i < 57 ? 100 : 108, h: i < 57 ? 100 : 108 }));
      const { engine } = wakingSetup({ AUSDT: 0 }, {
        loadColdStart: rise, hourlyTurnover: () => { throw new Error("unreadable"); },
        loadTickers: async () => [{ symbol: "AUSDT", last: 108, change24hPct: 8, high24h: 108, low24h: 100, quoteVolume24h: 5e7 }],
      });
      engine.start();
      await advance(100);
      frame(mini("AUSDT", 108, 100));
      await advance(6000);
      expect(engine.snapshot().impulses.map((r) => r.symbol)).toEqual(["AUSDT"]);
      expect(engine.snapshot().waking).toMatchObject({ rows: [], known: 0, total: 1 });
      expect(quietLog.warn.mock.calls.filter(([m]) => m === "screener: waking coins incomplete")).toHaveLength(1);
      engine.stop();
    });
  });

  test("«Монеты в игре» drops a coin that went silent while the others trade, but not after an outage of the whole stream", async () => {
    const { engine } = setup({
      listed: async () => [info("BTCUSDT"), info("HALTUSDT"), info("DEADUSDT")],
      tickers: async () => ["BTCUSDT", "HALTUSDT", "DEADUSDT"].map((symbol) => ({ symbol, last: 100, change24hPct: 0, high24h: 400, low24h: 100, quoteVolume24h: 9e9 })),
    });
    const shown = () => engine.snapshot().inPlay?.rows.map((r) => r.symbol).sort();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100, 90), mini("HALTUSDT", 100, 400));
    await advance(5000);
    expect(shown()).toEqual(["BTCUSDT", "DEADUSDT", "HALTUSDT"]); // DEADUSDT: only the start-up numbers so far

    await advance(600_000); // no frames at all: nobody is singled out
    expect(shown()).toEqual(["BTCUSDT", "DEADUSDT", "HALTUSDT"]);
    frame(mini("BTCUSDT", 101, 90)); // the stream is back, the others have their time to tick
    await advance(6000);
    expect(shown()).toEqual(["BTCUSDT", "DEADUSDT", "HALTUSDT"]);

    for (let i = 0; i < 65; i++) {
      frame(mini("BTCUSDT", 100 + (i % 2), 90));
      await advance(5000);
    }
    expect(shown()).toEqual(["BTCUSDT"]);
    engine.stop();
  });

  test("5m change: price now against the price five minutes ago, per second buffer", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100));
    await advance(300_000); // Binance sends nothing for an unchanged symbol: the price carries over
    frame(mini("BTCUSDT", 105));
    await advance(1000);
    expect(engine.snapshot().tickers[0].change5mPct).toBeCloseTo(5, 1);
    engine.stop();
  });

  test("a symbol with less than five minutes of history has no 5m change", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100));
    await advance(120_000);
    frame(mini("BTCUSDT", 105));
    await advance(1000);
    expect(engine.snapshot().tickers[0].change5mPct).toBeNull();
    engine.stop();
  });

  test("every second it emits `tickers` with the rows that changed, stamped with exchange time", async () => {
    clockOffsetMs = 2500; // the exchange is 2.5 s ahead of this machine
    const { engine, events } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100), mini("ETHUSDT", 2000));
    await advance(1000);
    expect(events.filter((e) => e.tickers.length > 0)).toHaveLength(1);
    expect(events[0].tickers.map((t) => t.symbol).sort()).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(Math.abs(events[0].ts - (Date.now() + 2500))).toBeLessThanOrEqual(1000);

    frame(mini("BTCUSDT", 101));
    await advance(1000);
    expect(events).toHaveLength(2);
    expect(events[1].tickers.map((t) => t.symbol)).toEqual(["BTCUSDT"]);

    await advance(1000); // nothing moved: the event still comes (heartbeat, fresh `ts`), without rows
    expect(events).toHaveLength(3);
    expect(events[2].tickers).toEqual([]);
    expect(events[2].ts).toBeGreaterThan(events[1].ts);
    engine.stop();
  });

  test("a failed exchangeInfo load is retried and the engine recovers", async () => {
    let calls = 0;
    const { engine } = setup({
      listed: async () => {
        if (++calls === 1) throw new Error("offline");
        return [info("BTCUSDT")];
      },
    });
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100));
    await advance(1000);
    expect(engine.snapshot().tickers).toEqual([]);
    await advance(10_000);
    expect(engine.snapshot().tickers.map((t) => t.symbol)).toEqual(["BTCUSDT"]);
    engine.stop();
  });

  test("a message that is not a miniTicker frame is ignored", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    server.push("market", { e: "kline" });
    server.push("market", "garbage");
    frame(mini("BTCUSDT", 100));
    await advance(1000);
    expect(engine.snapshot().tickers).toHaveLength(1);
    engine.stop();
  });

  test("reports how many symbols it screens", async () => {
    const { engine } = setup();
    expect(engine.stats()).toEqual({ started: false, symbols: 0, gaps: [] });
    engine.start();
    await advance(100);
    expect(engine.stats()).toEqual({ started: true, symbols: 2, gaps: [] });
    engine.stop();
  });

  test("keeps from when to when the stream gave no prices", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    frame(mini("BTCUSDT", 100));
    const from = Date.now();
    await advance(20_000);
    frame(mini("BTCUSDT", 100)); // a short pause is none
    expect(engine.stats().gaps).toEqual([]);
    await advance(300_000);
    frame(mini("BTCUSDT", 100));
    expect(engine.stats().gaps).toHaveLength(1);
    const [gap] = engine.stats().gaps;
    expect(gap.to - gap.from).toBe(300_000);
    expect(gap.from).toBeGreaterThanOrEqual(from + 20_000);
    engine.stop();
  });

  test("an Impulse row stays active down to 4%, and is grey below", async () => {
    const { engine } = setup();
    engine.start();
    await advance(100);
    const price = async (x: number) => { frame(mini("BTCUSDT", x)); await advance(1000); return engine.snapshot().impulses.map((r) => r.state); };
    await price(100);
    expect(await price(105.2)).toEqual(["active"]);
    expect(await price(104.5)).toEqual(["active"]);
    expect(await price(105.1)).toEqual(["active"]);
    expect(await price(103.9)).toEqual(["tail"]);
    expect(await price(104.5)).toEqual(["tail"]); // back over 4% is not back over 5%
    engine.stop();
  });
});

describe("ScreenerEngine: Impulse", () => {
  function setupImpulse(over: Partial<ConstructorParameters<typeof ScreenerEngine>[0]> = {}) {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    const journal: JournalEntry[] = [];
    const engine = new ScreenerEngine({
      ws, loadListed: async () => [info("BTCUSDT"), info("SOLUSDT")], loadTickers: async () => [],
      now: () => Date.now(), log: quietLog, journal: (e) => journal.push(...e), ...over,
    });
    const events: EngineEvent[] = [];
    engine.onEvent((e) => events.push(e));
    return { engine, events, journal };
  }
  type DataOf = { [E in EngineEvent as E["type"]]: E["data"] };
  const of = <T extends keyof DataOf>(events: EngineEvent[], type: T): DataOf[T][] =>
    events.filter((e) => e.type === type).map((e) => e.data as DataOf[T]);

  test("a 5% move raises one `signal`, a `diff` row, and a journal line, within a second of the frame", async () => {
    const { engine, events, journal } = setupImpulse();
    engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100));
    await advance(60_000);
    frame(mini("SOLUSDT", 104.9));
    await advance(1000);
    expect(of(events, "signal")).toEqual([]);

    const sentAt = Date.now();
    frame(mini("SOLUSDT", 105));
    await advance(1000);
    const signals = of(events, "signal");
    expect(signals).toHaveLength(1);
    expect(signals[0].signal).toMatchObject({ symbol: "SOLUSDT", kind: "impulse5m", side: "long", movePct: 5 });
    expect(signals[0].ts - sentAt).toBeLessThanOrEqual(1000);
    expect(of(events, "diff").at(-1)).toMatchObject({ impulses: [{ symbol: "SOLUSDT", state: "active", m5Pct: 5 }], removed: [] });
    expect(engine.snapshot().impulses).toHaveLength(1);
    expect(journal).toMatchObject([{ symbol: "SOLUSDT", kind: "impulse5m", event: "raised", state: "active" }]);
    engine.stop();
  });

  test("Impulse rows carry «изменение OI за 15 мин» from Bybit, null when unknown; a change is a `diff`", async () => {
    let oi: number | null = 1.23456;
    const oiChange15m = vi.fn((symbol: string) => (symbol === "SOLUSDT" ? oi : null));
    const { engine, events, journal } = setupImpulse({ oiChange15m });
    engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100));
    await advance(1000);
    frame(mini("SOLUSDT", 106));
    await advance(1000);
    expect(engine.snapshot().impulses[0].oiChg15mPct).toBe(1.23);
    expect(of(events, "diff").at(-1)!.impulses[0].oiChg15mPct).toBe(1.23);
    expect(journal[0].payload).toMatchObject({ oiChg15mPct: 1.23 });

    oi = null; // Bybit went away
    await advance(1000);
    expect(of(events, "diff").at(-1)!.impulses[0].oiChg15mPct).toBeNull();
    oiChange15m.mockImplementation(() => { throw new Error("boom"); });
    await advance(1000);
    expect(engine.snapshot().impulses[0].oiChg15mPct).toBeNull(); // a failing source never stops the screener
    engine.stop();
  });

  test("`diff` carries only changes: nothing while the row stands still, `removed` when it leaves", async () => {
    const { engine, events, journal } = setupImpulse();
    engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100));
    await advance(1000);
    frame(mini("SOLUSDT", 106));
    await advance(1000);
    const diffs = () => of(events, "diff").length;
    const before = diffs();
    await advance(3000); // same price, same window: the row does not change
    expect(diffs()).toBe(before);

    await advance(300_000); // the low leaves the window: the condition stops, tail for 10 min
    expect(engine.snapshot().impulses[0].state).toBe("tail");
    await advance(600_000);
    expect(engine.snapshot().impulses).toEqual([]);
    expect(of(events, "diff").at(-1)).toMatchObject({ impulses: [], removed: ["SOLUSDT"] });
    expect(journal.map((j) => j.state)).toEqual(["active", "tail", "expired"]);
    engine.stop();
  });

  test("symbols below 10M of 24h turnover are not scanned", async () => {
    const { engine, events } = setupImpulse();
    engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100, 100, 9_000_000));
    await advance(1000);
    frame(mini("SOLUSDT", 110, 100, 9_000_000));
    await advance(1000);
    expect(of(events, "signal")).toEqual([]);
    engine.stop();
  });

  test("«Волатильность» mode signals on the range after the price came back", async () => {
    let mode: "move" | "volatility" = "move";
    const { engine, events } = setupImpulse({ impulseMode: () => mode });
    engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100));
    await advance(1000);
    frame(mini("SOLUSDT", 94));
    await advance(1000);
    frame(mini("SOLUSDT", 97));
    await advance(1000);
    expect(of(events, "signal")).toHaveLength(1); // the drop itself (−6%) in the default mode
    expect(engine.snapshot().impulses[0]).toMatchObject({ side: "short", state: "tail" }); // back to −3%: over
    mode = "volatility";
    await advance(1000);
    // the range 100 → 94 is still in the window; the later extreme is the low, so it is the short Signal again
    expect(engine.snapshot().impulses[0]).toMatchObject({ state: "active", side: "short" });
    expect(engine.snapshot().impulses[0].m5Pct).toBeCloseTo(-(100 / 94 - 1) * 100, 1);
    engine.stop();
  });

  test("cold start fills the buffer from 1m klines, so a move that started before the start is seen at once", async () => {
    const now = Date.now();
    const minute = Math.floor(now / 60_000) * 60_000;
    const candle = (t: number, o: number, h: number, l: number, c: number): Candle => ({
      t, o, h, l, c, v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed: t + 60_000 <= now,
    });
    const loadColdStart = vi.fn(async (symbol: string) =>
      symbol === "SOLUSDT"
        ? [candle(minute - 240_000, 100, 100.5, 99.8, 100), candle(minute - 180_000, 100, 101, 99.9, 101),
           candle(minute - 120_000, 101, 102, 100.9, 102), candle(minute - 60_000, 102, 103, 101.9, 103),
           candle(minute, 103, 103.5, 102.9, 103.4)]
        : [],
    );
    const { engine, events } = setupImpulse({
      loadColdStart,
      loadTickers: async () => [
        { symbol: "SOLUSDT", last: 103.4, change24hPct: 0, high24h: 104, low24h: 100, quoteVolume24h: 5e8 },
        { symbol: "BTCUSDT", last: 1, change24hPct: 0, high24h: 1, low24h: 1, quoteVolume24h: 2e6 },
      ],
    });
    engine.start();
    await advance(100);
    expect(loadColdStart.mock.calls.map((c) => c[0])).toEqual(["SOLUSDT"]); // BTC is below the 3M floor of the hour moves here
    frame(mini("SOLUSDT", 105, 100, 5e8)); // +5.2% from the cold-start low of 99.8
    await advance(1000);
    expect(of(events, "signal")).toHaveLength(1);
    expect(engine.snapshot().impulses[0].m5Pct).toBeCloseTo((105 / 99.8 - 1) * 100, 1);
    engine.stop();
  });

  test("a slow move: 10% within an hour is a row and an H33 from 3M of turnover, never an Impulse; the row leaves with a `diff`", async () => {
    const { engine, events, journal } = setupImpulse();
    engine.start();
    await advance(100);
    // 0.9% every 5 minutes: 5% within 5 minutes is never reached
    for (let i = 0; i <= 12; i++) {
      frame(mini("SOLUSDT", 100 + 0.9 * i, 100, 4e6), mini("BTCUSDT", 100 + 0.9 * i, 100, 2.9e6));
      await advance(300_000);
    }
    expect(of(events, "hint").flatMap((e) => e.hints.map((h) => [h.ruleId, h.symbol, h.text]))).toEqual([["H33", "SOLUSDT", "SOLUSDT: +10.8% за час"]]);
    expect(engine.snapshot()).toMatchObject({ impulses: [], hourMoves: [{ symbol: "SOLUSDT", side: "long", state: "active", m60Pct: 10.8 }] });
    // no Signal: neither the journal nor the counters of the backtest know it
    expect(of(events, "signal")).toEqual([]);
    expect(journal).toEqual([]);
    expect(engine.candidates()).toEqual([]);
    await advance(20 * 60_000); // the start of the move leaves the hour, then the 10 grey minutes
    expect(engine.snapshot().hourMoves).toEqual([]);
    expect(of(events, "diff").at(-1)).toMatchObject({ hourMoves: [], removedHourMoves: ["SOLUSDT"] });
    engine.stop();
  });

  describe("a coin that falls together with BTC (H34)", () => {
    const minute = 1_800_000_000_000;
    /** 1m candles at `base`, 0.1% wide, and the minute of the fall. */
    const candles = (base: number, low: number, close: number): Candle[] => Array.from({ length: 61 }, (_, i) => {
      const t = minute - (60 - i) * 60_000;
      const own = i < 60 ? { h: base * 1.0005, l: base * 0.9995, c: base } : { h: base, l: low, c: close };
      return { t, o: base, ...own, v: 1, qv: 1, takerBuyQv: 0.5, trades: 1, closed: true };
    });
    const loadMinutes = () => vi.fn(async (symbol: string) => (symbol === "BTCUSDT" ? candles(50_000, 49_880, 49_900) : candles(100, 98.4, 98.5)));
    const fall = async (over: Parameters<typeof setupImpulse>[0]) => {
      vi.setSystemTime(minute - 90_000);
      const run = setupImpulse(over);
      run.engine.start();
      await advance(100);
      for (let i = 0; i < 90; i++) {
        frame(mini("SOLUSDT", 100), mini("BTCUSDT", 50_000));
        await advance(1000);
      }
      for (let i = 0; i < 58; i++) {
        frame(mini("SOLUSDT", 98.5), mini("BTCUSDT", 49_900));
        await advance(1000);
      }
      return { ...run, hints: () => of(run.events, "hint").flatMap((e) => e.hints).filter((h) => h.ruleId === "H34") };
    };

    test("is told of within two seconds after the minute closes, once, with its take and stop", async () => {
      const load = loadMinutes();
      const { engine, hints } = await fall({ loadMinutes: load });
      expect(load).not.toHaveBeenCalled();
      for (let i = 0; i < 3; i++) {
        frame(mini("SOLUSDT", 98.5), mini("BTCUSDT", 49_900));
        await advance(1000);
      }
      expect(load.mock.calls.map((c) => c[0])).toEqual(["BTCUSDT", "SOLUSDT"]);
      expect(hints()).toMatchObject([{
        symbol: "SOLUSDT", tf: "5m", severity: "warning", text: "SOLUSDT -1.5% за минуту с BTC: вход сейчас, тейк 100, 10 мин",
        payload: { symbol: "SOLUSDT", side: "long", pct: -1.5, price: 98.5, take: 100, stop: 94.06, coins: 1 },
      }]);
      expect(hints()[0].ts - (minute + 60_000)).toBeLessThanOrEqual(2000);
      await advance(5 * 60_000);
      expect(hints()).toHaveLength(1);
      engine.stop();
    });

    test("is not told of again after a restart", async () => {
      const hintsSince = vi.fn((ruleId: string) => (ruleId === "H34" ? [{ symbol: "SOLUSDT", ts: minute - 20 * 60_000, payload: {} }] : []));
      const load = loadMinutes();
      const { engine } = await fall({ loadMinutes: load, hintsSince });
      await advance(3000);
      expect(load).not.toHaveBeenCalled();
      engine.stop();
    });

    test("is not judged after a gap in the stream within the minute", async () => {
      const load = loadMinutes();
      vi.setSystemTime(minute - 30_000);
      const { engine } = setupImpulse({ loadMinutes: load });
      engine.start();
      await advance(100);
      frame(mini("SOLUSDT", 100), mini("BTCUSDT", 50_000));
      await advance(50_000);
      frame(mini("SOLUSDT", 98.5), mini("BTCUSDT", 49_900));
      await advance(41_000);
      expect(load).not.toHaveBeenCalled();
      engine.stop();
    });
  });

  test("an Impulse that is 10% as well is told of once, as an Impulse; a restart remembers it, and an H33, for a day", async () => {
    const jump = async (engine: ScreenerEngine, price: number) => {
      engine.start();
      await advance(100);
      frame(mini("SOLUSDT", 100, 100, 5e7));
      await advance(1000);
      frame(mini("SOLUSDT", price, 100, 5e7));
      await advance(1000);
      engine.stop();
    };
    const rules = (events: EngineEvent[]) => of(events, "hint").flatMap((e) => e.hints.map((h) => h.ruleId));
    const first = setupImpulse();
    await jump(first.engine, 111);
    expect(rules(first.events)).toEqual(["H05"]);
    expect(first.engine.snapshot().hourMoves).toMatchObject([{ symbol: "SOLUSDT", m60Pct: 11 }]);

    const at = Date.now();
    const hintsSince = vi.fn((ruleId: string) => (ruleId === "H33" ? [{ symbol: "SOLUSDT", ts: at, payload: { symbol: "SOLUSDT", side: "short", pct: -10 } }] : []));
    const thin = setupImpulse({ hintsSince });
    thin.engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100, 100, 4e6));
    await advance(1000);
    frame(mini("SOLUSDT", 89, 100, 4e6));
    await advance(1000);
    expect(rules(thin.events)).toEqual([]);
    frame(mini("SOLUSDT", 99, 100, 4e6)); // +11% from 89, the other side; the fall from 100 is over
    await advance(1000);
    expect(rules(thin.events)).toEqual(["H33"]);
    expect(hintsSince).toHaveBeenCalledWith("H05", at - 86_400_000);
    thin.engine.stop();
  });

  test("cold start fills the hour as well: a move that began 40 minutes before the start is seen at once", async () => {
    const minute = Math.floor(Date.now() / 60_000) * 60_000;
    const loadColdStart = async () => Array.from({ length: 61 }, (_, i): Candle => {
      const c = i < 20 ? 100 : 100 + (i - 20) * 0.2; // 108 now
      return { t: minute - (60 - i) * 60_000, o: c, h: c, l: c, c, v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed: i < 60 };
    });
    const { engine, events } = setupImpulse({
      loadColdStart, loadTickers: async () => [{ symbol: "SOLUSDT", last: 108, change24hPct: 0, high24h: 108, low24h: 100, quoteVolume24h: 4e6 }],
    });
    engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 110.5, 100, 4e6));
    await advance(1000);
    expect(engine.snapshot()).toMatchObject({ impulses: [], hourMoves: [{ symbol: "SOLUSDT", m60Pct: 10.5 }] });
    expect(of(events, "hint")).toHaveLength(1);
    engine.stop();
  });

  test("a restart within 15 minutes does not raise the same Impulse (and its H05) again", async () => {
    const first = setupImpulse();
    first.engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100));
    await advance(1000);
    frame(mini("SOLUSDT", 106));
    await advance(1000);
    first.engine.stop();
    expect(first.journal).toHaveLength(1);

    const loadImpulses = vi.fn(() => [{ event: "state" as const, payload: "not a row" }, ...first.journal]);
    const { engine, events } = setupImpulse({ loadImpulses });
    engine.start();
    expect(loadImpulses).toHaveBeenCalledWith(Date.now() - 15 * 60_000);
    expect(engine.snapshot().impulses).toMatchObject([{ symbol: "SOLUSDT", state: "active" }]);
    await advance(100);
    frame(mini("SOLUSDT", 100));
    await advance(1000);
    frame(mini("SOLUSDT", 107));
    await advance(1000);
    expect(engine.snapshot().impulses).toMatchObject([{ state: "active", m5Pct: 7, since: (first.journal[0].payload as { since: number }).since }]);
    expect(of(events, "signal")).toEqual([]);
    expect(of(events, "hint")).toEqual([]);
    engine.stop();
  });

  test("an Impulse taken back runs out even if its symbol gets no price any more", async () => {
    const first = setupImpulse();
    first.engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100));
    await advance(1000);
    frame(mini("SOLUSDT", 106));
    await advance(1000);
    first.engine.stop();
    const { engine } = setupImpulse({ loadImpulses: () => first.journal });
    engine.start();
    await advance(1000);
    expect(engine.snapshot().impulses).toMatchObject([{ state: "active" }]); // its price window may still fill
    await advance(5 * 60_000);
    expect(engine.snapshot().impulses).toMatchObject([{ state: "tail" }]);
    await advance(10 * 60_000);
    expect(engine.snapshot().impulses).toEqual([]);
    engine.stop();
  });

  test("an Impulse whose tail ran out while the server was down leaves the page that already had it", async () => {
    const first = setupImpulse();
    first.engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100));
    await advance(1000);
    frame(mini("SOLUSDT", 106));
    await advance(1000);
    await advance(301_000);
    first.engine.stop();
    expect(first.journal.map((l) => l.state)).toEqual(["active", "tail"]);
    vi.setSystemTime(Date.now() + 11 * 60_000);

    const { engine, events } = setupImpulse({
      loadImpulses: () => first.journal.map((l) => ({ ...l, event: "state" as const })),
    });
    engine.start();
    expect(engine.snapshot().impulses).toHaveLength(1); // a page connects before the first tick
    await advance(1000);
    expect(engine.snapshot().impulses).toEqual([]);
    expect(of(events, "diff")).toMatchObject([{ impulses: [], removed: ["SOLUSDT"] }]);
    engine.stop();
  });

  test("an unreadable journal does not stop the start", async () => {
    const { engine } = setupImpulse({ loadImpulses: () => { throw new Error("locked"); } });
    engine.start();
    expect(engine.stats().started).toBe(true);
    expect(quietLog.warn).toHaveBeenCalledWith("screener: journal unreadable, open Impulses not taken back", expect.anything());
    engine.stop();
  });

  test("a failing journal does not stop the screener", async () => {
    const { engine, events } = setupImpulse({ journal: () => { throw new Error("disk full"); } });
    engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100));
    await advance(1000);
    frame(mini("SOLUSDT", 106));
    await advance(1000);
    expect(of(events, "signal")).toHaveLength(1);
    expect(quietLog.warn).toHaveBeenCalledWith("screener: signals journal write failed", expect.anything());
    engine.stop();
  });
});

describe("ScreenerEngine: Candidates (PRD §10.1)", () => {
  function setupCandidates(universe: string[], rating?: RatingEngine) {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    let breakoutRows: { symbol: string; side: "long" | "short" }[] = [];
    // only what the engine calls; the Breakout itself is tested in breakout-screener.test.ts
    const breakout = {
      start: () => {}, stop: () => {}, refreshUniverse: () => {}, tick: () => [],
      members: () => new Set(universe), rows: () => breakoutRows, warmup: () => ({ ready: 0, total: 0 }), rvol5m: () => null,
    } as unknown as BreakoutScreener;
    const engine = new ScreenerEngine({
      ws, loadListed: async () => [info("BTCUSDT"), info("SOLUSDT"), info("DOGEUSDT")], loadTickers: async () => [],
      now: () => Date.now(), log: quietLog, breakout, rating,
    });
    return { engine, setBreakouts: (rows: typeof breakoutRows) => { breakoutRows = rows; } };
  }

  test("a Universe symbol with a Signal becomes a Candidate and drops out when the Signal ends", async () => {
    const { engine } = setupCandidates(["SOLUSDT", "BTCUSDT"]);
    engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100), mini("DOGEUSDT", 1));
    await advance(1000);
    expect(engine.candidates()).toEqual([]);

    frame(mini("SOLUSDT", 106), mini("DOGEUSDT", 1.06)); // both make an Impulse
    await advance(1000);
    // DOGE is not in the Universe: its Impulse shows, but it is no Candidate
    expect(engine.snapshot().impulses.map((r) => r.symbol).sort()).toEqual(["DOGEUSDT", "SOLUSDT"]);
    expect(engine.candidates()).toEqual(["SOLUSDT"]);

    await advance(300_000); // the condition stops: the grey tail still counts as an active Signal
    expect(engine.snapshot().impulses.find((r) => r.symbol === "SOLUSDT")?.state).toBe("tail");
    expect(engine.candidates()).toEqual(["SOLUSDT"]);
    await advance(600_000); // the tail is over: the row is gone, and so is the Candidate
    expect(engine.snapshot().impulses).toEqual([]);
    expect(engine.candidates()).toEqual([]);
    engine.stop();
  });

  test("a Breakout row in any state makes a Candidate, until the row leaves", async () => {
    const { engine, setBreakouts } = setupCandidates(["SOLUSDT", "BTCUSDT"]);
    engine.start();
    await advance(100);
    setBreakouts([{ symbol: "BTCUSDT", side: "long" }, { symbol: "BTCUSDT", side: "short" }]);
    expect(engine.candidates()).toEqual(["BTCUSDT"]);
    setBreakouts([]);
    expect(engine.candidates()).toEqual([]);
    engine.stop();
  });

  test("the first 30 of the Scalp Rating join the Candidates, Universe symbols only", () => {
    const symbols = Array.from({ length: 35 }, (_, i) => `S${String(i).padStart(2, "0")}USDT`);
    let rows = symbols.map((symbol, i) => ({ symbol, rank: i + 1 }));
    const rating = {
      start: () => {}, stop: () => {}, tick: () => null, latest: () => ({ rows }),
    } as unknown as RatingEngine;
    const universe = symbols.filter((s) => s !== "S03USDT"); // left the Universe after the last recalculation
    const { engine } = setupCandidates(universe, rating);
    expect(engine.candidates()).toEqual(symbols.slice(0, 30).filter((s) => s !== "S03USDT"));
    rows = rows.slice(10);
    expect(engine.candidates()).toEqual(symbols.slice(10, 40));
  });

  test("without a Breakout screener (no Universe) there are no Candidates", () => {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    const engine = new ScreenerEngine({ ws, loadListed: async () => [], loadTickers: async () => [], now: () => Date.now(), log: quietLog });
    expect(engine.candidates()).toEqual([]);
  });
});

describe("ScreenerEngine: Scalp Rating (PRD §10.6)", () => {
  test("hands the Universe, 5m candles, turnover, tick time and Signals to the rating and publishes `rating`", async () => {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    const breakout = {
      start: () => {}, stop: () => {}, refreshUniverse: () => {}, tick: () => [],
      members: () => new Set(["SOLUSDT"]), rows: () => [], warmup: () => ({ ready: 0, total: 0 }), rvol5m: () => null,
      closed5m: (s: string) => (s === "SOLUSDT" ? [] : null),
    } as unknown as BreakoutScreener;
    const seen: RatingContext[] = [];
    const event = { ts: 1, rows: [], scores: {}, betas: {}, warmup: { ready: 1, total: 1 }, calibrated: false, gaps: [] };
    const rating = {
      start: vi.fn(), stop: vi.fn(), latest: () => event,
      tick: (ctx: RatingContext) => { seen.push(ctx); return event; },
    } as unknown as RatingEngine;
    const engine = new ScreenerEngine({
      ws, loadListed: async () => [info("SOLUSDT")], loadTickers: async () => [], now: () => Date.now(), log: quietLog, breakout, rating,
    });
    const events: EngineEvent[] = [];
    engine.onEvent((e) => events.push(e));
    engine.start();
    expect(rating.start).toHaveBeenCalled();
    await advance(100);
    frame(mini("SOLUSDT", 100, 100, 70_000_000));
    await advance(1000);
    const ctx = seen.at(-1)!;
    expect([...ctx.universe]).toEqual(["SOLUSDT"]);
    expect(ctx.candles5m("SOLUSDT")).toEqual([]);
    expect(ctx.turnover("SOLUSDT")).toBe(70_000_000);
    expect(ctx.lastTickAt("SOLUSDT")).toBeGreaterThan(0);
    expect(ctx.lastTickAt("BTCUSDT")).toBeNull();
    expect(events.some((e) => e.type === "rating")).toBe(true);
    expect(engine.snapshot().rating).toBe(event);
    engine.stop();
    expect(rating.stop).toHaveBeenCalled();
  });

  test("a new Signal carries the SR of its symbol at that second; a symbol without SR gets none", async () => {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    const breakout = {
      start: () => {}, stop: () => {}, refreshUniverse: () => {}, tick: () => [],
      members: () => new Set(["SOLUSDT", "DOGEUSDT"]), rows: () => [], warmup: () => ({ ready: 0, total: 0 }), rvol5m: () => null,
      closed5m: () => [],
    } as unknown as BreakoutScreener;
    const asked: { symbol: string; impulses: number }[] = [];
    const rating = {
      start: () => {}, stop: () => {}, latest: () => null, tick: () => null,
      instantSr: (symbol: string, ctx: RatingContext) => {
        asked.push({ symbol, impulses: ctx.impulses.length });
        return symbol === "SOLUSDT" ? 74.2 : null;
      },
    } as unknown as RatingEngine;
    const journal: JournalEntry[] = [];
    const engine = new ScreenerEngine({
      ws, loadListed: async () => [info("SOLUSDT"), info("DOGEUSDT")], loadTickers: async () => [], now: () => Date.now(),
      log: quietLog, breakout, rating, journal: (entries) => journal.push(...entries),
    });
    const events: EngineEvent[] = [];
    engine.onEvent((e) => events.push(e));
    engine.start();
    await advance(100);
    frame(mini("SOLUSDT", 100), mini("DOGEUSDT", 1));
    await advance(1000);
    frame(mini("SOLUSDT", 106), mini("DOGEUSDT", 1.06));
    await advance(1000);
    const signals = events.flatMap((e) => (e.type === "signal" ? [e.data.signal] : []));
    expect(signals.find((x) => x.symbol === "SOLUSDT")?.sr).toBe(74.2);
    expect(signals.find((x) => x.symbol === "DOGEUSDT")).not.toHaveProperty("sr");
    // the rating saw the new Impulses: the Signal's own s_setup is in its SR
    expect(asked.every((a) => a.impulses === 2)).toBe(true);
    // and the journal line of the raised Signal keeps it
    expect(journal.find((j) => j.symbol === "SOLUSDT" && j.event === "raised")?.payload).toMatchObject({ sr: 74.2 });
    expect(journal.find((j) => j.symbol === "DOGEUSDT")?.payload).not.toHaveProperty("sr");
    engine.stop();
  });
});

describe("ScreenerEngine: rule Hints (PRD §11.3)", () => {
  function setupRules(over: Partial<ConstructorParameters<typeof ScreenerEngine>[0]> = {}) {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    const db = new Database(":memory:");
    migrate(db);
    const candles = Array.from({ length: 12 }, (_, i) => ({ t: i, qv: 2_000_000, closed: true })) as Candle[]; // 400K a minute
    const breakout = {
      start: () => {}, stop: () => {}, refreshUniverse: () => {}, tick: () => [],
      members: () => new Set(["SOLUSDT"]), rows: () => [], warmup: () => ({ ready: 0, total: 0 }), rvol5m: () => null,
      closed5m: (s: string) => (s === "SOLUSDT" ? candles : null),
    } as unknown as BreakoutScreener;
    const rating = {
      start: () => {}, stop: () => {}, tick: () => null, latest: () => ({ rows: [], betas: { BTCUSDT: 1, SOLUSDT: 1.4, DOGEUSDT: 0.8 } }),
      instantSr: () => null,
    } as unknown as RatingEngine;
    const journal = new HintJournal(db);
    const engine = new ScreenerEngine({
      ws, loadListed: async () => [info("BTCUSDT"), info("SOLUSDT"), info("DOGEUSDT")], loadTickers: async () => [],
      now: () => Date.now(), log: quietLog, breakout, rating, hintJournal: (h) => journal.record(h), lastHints: (since) => journal.lastRaised(since),
      liquidations: new LiquidationTracker({ ws, store: () => new LiquidationStore(db), log: quietLog }), ...over,
    });
    const sent: { hints: string[]; ended: string[] }[] = [];
    engine.onEvent((e) => {
      if (e.type === "hint") sent.push({ hints: e.data.hints.map((h) => `${h.ruleId} ${h.symbol}`).sort(), ended: e.data.ended });
    });
    return { engine, journal, sent };
  }
  const all = (btc: number, sol: number, doge: number) => frame(mini("BTCUSDT", btc), mini("SOLUSDT", sol), mini("DOGEUSDT", doge));
  /** The stream goes on for `ms`, with another coin's price only: nobody's price here moves. */
  const live = async (ms: number) => {
    for (let left = ms; left > 0; left -= 10_000) {
      frame(mini("QUIETUSDT", 1));
      await advance(Math.min(left, 10_000));
    }
  };

  test("H20 for the symbols with β > 1, in the same event as the derived Hints of that second", async () => {
    const { engine, sent, journal } = setupRules();
    engine.start();
    await advance(100);
    all(100, 100, 100);
    await live(300_000);
    all(101, 106, 101);
    await advance(3000);
    expect(sent).toEqual([{ hints: ["H05 SOLUSDT", "H20 SOLUSDT"], ended: [] }]);
    expect(journal.recent().find((h) => h.ruleId === "H20")).toMatchObject({ tf: "5m", payload: { side: "long", pct: 1, beta: 1.4 } });
    engine.stop();
  });

  test("H11 from the live stream at half the hour's average minute; its end is published once the minute is over", async () => {
    const { engine, sent, journal } = setupRules();
    engine.start();
    await advance(100);
    all(100, 100, 100);
    const liquidate = (s: string, usdt: number) => server.push("market", { e: "forceOrder", o: { s, S: "SELL", ap: "1", z: String(usdt), T: Date.now() } });
    liquidate("SOLUSDT", 150_000);
    liquidate("DOGEUSDT", 99_999); // outside the Universe: from 50M in 24 h, below the floor of 100K
    await advance(30_000);
    expect(sent).toEqual([]);
    liquidate("SOLUSDT", 50_000);
    await advance(1000);
    expect(sent).toEqual([{ hints: ["H11 SOLUSDT"], ended: [] }]);
    const [hint] = journal.recent();
    expect(hint).toMatchObject({ severity: "critical", tf: "1m", payload: { liquidated: "long", usdt: 200_000, threshold: 200_000 } });
    await advance(60_000);
    expect(sent.slice(1)).toEqual([{ hints: [], ended: [hint.id] }]);
    engine.stop();
  });

  test("H09 compares the price of 15 minutes ago with the OI change of the same 15 minutes", async () => {
    let oi: number | null = 1.996; // shown as 2.00, still below the threshold
    const { engine, sent } = setupRules({ oiChange15m: (s) => (s === "SOLUSDT" ? oi : null) });
    engine.start();
    await advance(100);
    all(100, 100, 100);
    await live(14 * 60_000);
    frame(mini("SOLUSDT", 100.6));
    await live(30_000);
    expect(sent).toEqual([]); // no price of 15 minutes ago yet
    await live(60_000);
    expect(sent).toEqual([]);
    oi = 2;
    await advance(1000);
    expect(sent).toEqual([{ hints: ["H09 SOLUSDT"], ended: [] }]);
    engine.stop();
  });

  test("no H09 and no H20 from prices carried over a gap of the stream, until a whole window has passed after it", async () => {
    const { engine, sent } = setupRules({ oiChange15m: (s) => (s === "SOLUSDT" ? 5 : null) });
    engine.start();
    await advance(100);
    all(100, 100, 100);
    await live(60_000);
    frame(mini("SOLUSDT", 101));
    await advance(16 * 60_000); // the stream is gone, Bybit's OI is not
    expect(sent).toEqual([]);
    all(102, 102, 100); // ten minutes of drift are not a move of five
    await live(299_000);
    expect(sent).toEqual([]);
    frame(mini("BTCUSDT", 103.1));
    await live(3000);
    expect(sent).toEqual([{ hints: ["H20 SOLUSDT"], ended: [] }]);
    engine.stop();
  });

  test("H11 outside the Universe takes the average minute of the last 24 hours", async () => {
    const { engine, sent } = setupRules();
    engine.start();
    await advance(100);
    frame(mini("DOGEUSDT", 1, 1, 720_000_000)); // 500K a minute
    const liquidate = (usdt: number) => server.push("market", { e: "forceOrder", o: { s: "DOGEUSDT", S: "BUY", ap: "1", z: String(usdt), T: Date.now() } });
    liquidate(249_000);
    await advance(2000);
    expect(sent).toEqual([]);
    liquidate(1000);
    await advance(2000);
    expect(sent).toEqual([{ hints: ["H11 DOGEUSDT"], ended: [] }]);
    engine.stop();
  });

  test("a source that fails for one symbol is logged once and stops no other symbol's Hint", async () => {
    const { engine, sent } = setupRules({
      funding8hPct: (s) => { if (s === "BTCUSDT") throw new Error("boom"); return s === "DOGEUSDT" ? 0.06 : null; },
    });
    engine.start();
    await advance(100);
    all(100, 100, 100);
    await advance(5000);
    expect(sent).toEqual([{ hints: ["H14 DOGEUSDT"], ended: [] }]);
    expect(quietLog.warn).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  test("H14 for any listed symbol, by funding or by the ratio; a restart within the hour does not repeat it", async () => {
    const over = {
      funding8hPct: (s: string) => (s === "BTCUSDT" ? 0.06 : 0.01), longShortRatio: (s: string) => (s === "DOGEUSDT" ? 2.7 : null),
    };
    const { engine, sent, journal } = setupRules(over);
    engine.start();
    await advance(100);
    all(100, 100, 100);
    await advance(5000);
    expect(sent).toEqual([{ hints: ["H14 BTCUSDT", "H14 DOGEUSDT"], ended: [] }]);
    engine.stop();

    const next = setupRules({ ...over, lastHints: (since) => journal.lastRaised(since) });
    next.engine.start();
    await advance(100);
    all(100, 100, 100);
    await advance(3_580_000);
    expect(next.sent).toEqual([]);
    await advance(30_000);
    expect(next.sent).toHaveLength(1);
    next.engine.stop();
  });

  test("H28: a pump of any listed symbol comes to the previous 4h High; asked for once it is a pump, not repeated after a restart", async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 22, 9));
    const H4 = 14_400_000;
    const loadKlines = vi.fn(async () => Array.from({ length: 30 }, (_, i): Candle => ({
      t: Date.UTC(2026, 11, 22, 8) - (30 - i) * H4, o: 100, h: i === 29 ? 106 : 101, l: 99, c: 100, v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed: true,
    })));
    const pump = async (engine: ScreenerEngine) => {
      engine.start();
      await advance(100);
      all(100, 100, 100);
      await advance(5000);
      expect(loadKlines).not.toHaveBeenCalled();
      all(100, 100, 105.5);
      await advance(3000);
      expect(loadKlines).toHaveBeenCalledTimes(1);
      all(100, 100, 106.1);
      await advance(3000);
      engine.stop();
    };
    const { engine, sent, journal } = setupRules({ loadKlines });
    await pump(engine);
    expect(sent.map((s) => s.hints)).toEqual([["H05 DOGEUSDT"], ["H28 DOGEUSDT"]]);
    expect(loadKlines).toHaveBeenCalledWith("DOGEUSDT", "4h", 499);
    expect(journal.since("H28", 0)).toMatchObject([{ symbol: "DOGEUSDT", payload: { level: "PH", from: 106, to: 106 } }]);

    loadKlines.mockClear();
    const next = setupRules({ loadKlines, hintsSince: (id, since) => journal.since(id, since) });
    await pump(next.engine);
    expect(next.sent.flatMap((s) => s.hints)).not.toContain("H28 DOGEUSDT");
  });

  test("H28: a coin that fell more than it rose in the same 5 minutes is a fall in the table, and still comes to its 4h High", async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 22, 9));
    const loadKlines = vi.fn(async () => Array.from({ length: 30 }, (_, i): Candle => ({
      t: Date.UTC(2026, 11, 22, 8) - (30 - i) * 14_400_000, o: 90, h: i === 29 ? 95 : 91, l: 89, c: 90, v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed: true,
    })));
    const { engine, sent } = setupRules({ loadKlines });
    engine.start();
    await advance(100);
    for (const price of [105, 105, 90, 94.6, 95.2]) {
      all(100, 100, price);
      await advance(3000);
    }
    // −14% from 105 while +5.8% from 90
    expect(engine.snapshot().impulses).toMatchObject([{ symbol: "DOGEUSDT", side: "short" }]);
    expect(sent.flatMap((s) => s.hints)).toEqual(["H05 DOGEUSDT", "H28 DOGEUSDT"]);
    engine.stop();
  });
});

describe("ScreenerEngine: retests for Telegram (PRD §13.2)", () => {
  const row = (state: "confirmed" | "breaking") => ({
    id: "b1", symbol: "SOLUSDT", side: "long" as const, state, level: 100, price: 101, distPct: 1, distAtr: 1, rvol: 2, oiChg3Pct: null,
    strength: 70, overheated: false, since: Date.now(), stateSince: Date.now(),
  });
  const memo = () => ({ atr: 1, breakCandleT: 0, confirmedAt: Date.now(), confirmRvol: 2, failedAt: null, seenClosedT: 0 });

  function setupRetests(over: Partial<ConstructorParameters<typeof ScreenerEngine>[0]> = {}) {
    const ws = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog });
    const events: BreakoutEvent[] = [];
    const breakout = {
      start: () => {}, stop: () => {}, refreshUniverse: () => {}, tick: () => events.splice(0), members: () => new Set(["SOLUSDT"]),
      rows: () => [], warmup: () => ({ ready: 0, total: 0 }), rvol5m: () => null, closed5m: () => null,
    } as unknown as BreakoutScreener;
    const engine = new ScreenerEngine({
      ws, loadListed: async () => [info("SOLUSDT")], loadTickers: async () => [], now: () => Date.now(), log: quietLog, breakout, ...over,
    });
    const told: string[] = [];
    engine.onEvent((e) => {
      if (e.type === "retest") told.push(...e.data.retests.map((r) => `${r.kind} ${r.symbol} ${r.price}`));
    });
    const price = async (p: number) => {
      server.push("market", [mini("SOLUSDT", p)]);
      await advance(1000);
    };
    return { engine, events, told, price };
  }

  const confirm = (): BreakoutEvent => ({
    type: "state", row: row("confirmed"), memo: memo(),
    signal: { id: "b1", ts: Date.now(), symbol: "SOLUSDT", kind: "breakout15m", side: "long", state: "confirmed" },
  });

  test("the level of a confirmed Breakout is watched after its row has gone", async () => {
    const { engine, events, told, price } = setupRetests();
    engine.start();
    await advance(100);
    await price(101);
    events.push(confirm());
    await price(101);
    events.push({ type: "expired", row: { ...row("confirmed"), state: "expired" } });
    await price(101);
    await price(100.1);
    await price(101);
    await price(100);
    expect(told).toEqual(["level SOLUSDT 100"]);
    engine.stop();
  });

  test("after a restart the confirmed Breakouts come back from the journal; a price carried over a gap tells nothing", async () => {
    const loadBreakouts = vi.fn(() => [
      { state: "breaking", payload: { ...row("breaking"), id: "b0", memo: memo() } },
      { state: "confirmed", payload: { ...row("confirmed"), memo: memo() } },
    ]);
    const { engine, told, price } = setupRetests({ loadBreakouts });
    engine.start();
    expect(loadBreakouts).toHaveBeenCalledWith(Date.now() - 4 * 3_600_000);
    await advance(100);
    await price(101);
    await price(100.1);
    expect(told).toEqual(["level SOLUSDT 100"]);
    engine.stop();

    const gapped = setupRetests({ loadBreakouts });
    gapped.engine.start();
    await advance(100);
    await gapped.price(101);
    await advance(120_000);
    await gapped.price(100.1);
    expect(gapped.told).toEqual([]);
    gapped.engine.stop();
  });

  test("a coin that has not ticked since a gap is not looked at with its old price", async () => {
    const { engine, events, told, price } = setupRetests();
    engine.start();
    await advance(100);
    await price(101);
    events.push(confirm());
    await price(101);
    await advance(120_000);
    server.push("market", [mini("QUIETUSDT", 1)]); // the stream is back, this coin's price has not changed
    await advance(2000);
    await price(100.1); // its first look since the gap: at the level, so counted as told
    await price(101);
    await price(100);
    expect(told).toEqual([]);
    engine.stop();
  });

  test("while the stream is silent nothing is looked at, so nothing is loaded either", async () => {
    const loadKlines = vi.fn(async (): Promise<Candle[]> => []);
    const { engine, price } = setupRetests({ loadKlines, slopingRetests: () => true });
    engine.start();
    await advance(5000); // not a frame yet
    expect(loadKlines).not.toHaveBeenCalled();
    await price(100);
    expect(loadKlines).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  test("Sloping Lines: the Universe's 4h candles are asked for only while the watch is wanted", async () => {
    const loadKlines = vi.fn(async (): Promise<Candle[]> => []);
    let wanted = false;
    const { engine, price } = setupRetests({ loadKlines, slopingRetests: () => wanted });
    engine.start();
    await advance(100);
    await price(100);
    expect(loadKlines).not.toHaveBeenCalled();
    wanted = true;
    await price(100);
    expect(loadKlines).toHaveBeenCalledWith("SOLUSDT", "4h", 120);
    engine.stop();
  });
});
