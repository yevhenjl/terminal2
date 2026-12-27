import { z } from "zod";
import { ClockSync, type TimeSample } from "@/lib/clock/clock-sync";
import { createServerSocket } from "@/lib/fixtures/server-socket";
import { fixturesEnabled } from "@/lib/fixtures/server";
import { parseBookTicker } from "@/lib/exchange/binance/all-market";
import { eventTimeOf } from "@/lib/exchange/binance/event-time";
import { fetchBinance } from "@/lib/exchange/binance/rest";
import { BINANCE_WS } from "@/lib/exchange/binance/ws-endpoint";
import { klinesWeight, parseKlineRows } from "@/lib/exchange/binance/klines";
import { parseOiHistRows } from "@/lib/exchange/binance/open-interest";
import { parseLongShortRatio } from "@/lib/exchange/binance/long-short";
import { tfMs } from "@/lib/chart/countdown";
import { DEFAULTS } from "@/config/defaults";
import { ScreenerEngine } from "@/lib/screener/engine";
import { BreakoutScreener, KLINE_PROTOCOL, type KlineRoute } from "@/lib/screener/breakout-screener";
import { restLimiter } from "@/lib/exchange/binance/rate-limiter";
import type { Candle, HtfTF, TF } from "@/lib/types";
import { SignalJournal } from "@/lib/signals/journal";
import { BYBIT_WS } from "@/lib/exchange/bybit/rest";
import { WsManager } from "@/lib/ws/ws-manager";
import { BYBIT_PROTOCOL, BybitOiService, loadBybitInstruments } from "./bybit-oi";
import { FocusStore, evaluatedSymbols as evaluated } from "./focus";
import type { WsHealth } from "./health";
import { isStopping, onShutdown } from "./shutdown";
import { OiFallback } from "./oi-fallback";
import { LongShortRatios } from "./long-short";
import { loadFundingInfo } from "./funding-info";
import { AlertStore } from "@/lib/alerts/store";
import { AlertWatcher } from "@/lib/alerts/watcher";
import { TradeJournal } from "@/lib/trades/journal";
import { TradeStore } from "@/lib/trades/store";
import { ArchiveLoader } from "@/lib/backtest/archive/loader";
import { weightsOfE } from "@/lib/backtest/plan-history";
import { BacktestRunner } from "@/lib/backtest/runner";
import { BacktestStore } from "@/lib/backtest/store";
import { topSymbols } from "@/lib/backtest/top-symbols";
import { RatingEngine } from "@/lib/rating/rating-engine";
import { ReversalJournal } from "@/lib/reversal/journal";
import { ON_DEMAND_PROTOCOL, type OnDemandRoute } from "@/lib/reversal/one-minute-feed";
import { ReversalEngine } from "@/lib/reversal/reversal-engine";
import { RatingSnapshots } from "@/lib/rating/snapshots";
import { HintJournal } from "@/lib/hints/journal";
import { LiquidationStore } from "@/lib/liquidations/store";
import { LiquidationTracker } from "@/lib/liquidations/tracker";
import { TelegramNotifier } from "@/lib/notify/telegram/notifier";
import { TelegramSender } from "@/lib/notify/telegram/sender";
import { consoleLogger } from "@/lib/log";
import { PumpCandleStore } from "@/lib/pumps/candle-store";
import type { PumpHabit } from "@/lib/waking/waking";
import { CoinGecko } from "@/lib/pumps/coingecko";
import { LoadPaused, PumpService } from "@/lib/pumps/pump-service";
import { UnlockFile } from "@/lib/pumps/unlock-file";
import { UnlockService } from "@/lib/pumps/unlock-service";
import { defaultSettings } from "@/lib/settings/schema";
import type { Settings } from "@/lib/types";
import { getSymbols, getTickers24h } from "./market-data";
import { settingsDb, settingsStore } from "./settings-store";

const timeResponse = z.object({ serverTime: z.number() });

/**
 * Exchange time for the clock sync. With FIXTURES=1 there is no exchange: its clock is ours, so
 * the offset stays 0 instead of showing the age of the recording as a clock warning.
 */
export async function fetchExchangeTime(): Promise<TimeSample> {
  if (fixturesEnabled()) {
    const now = Date.now();
    return { exchangeTime: now, sentAt: now, receivedAt: now };
  }
  const result = await fetchBinance("/fapi/v1/time", {});
  if (!result.ok) throw new Error(`/fapi/v1/time answered ${result.error.status}`);
  // the round trip starts when the request leaves, not when it joined the limiter's queue
  return { exchangeTime: timeResponse.parse(await result.response.json()).serverTime, sentAt: result.sentAt, receivedAt: result.fetchedAt };
}

interface Runtime {
  clock: ClockSync;
  wsManagers: Map<string, Pick<WsManager<string>, "health">>;
  screener: ScreenerEngine | null;
  bybitOi: BybitOiService | null;
  focus: FocusStore;
  oiFallback: OiFallback | null;
  longShort: LongShortRatios | null;
  liquidations: LiquidationStore | null;
  hints: HintJournal | null;
  alerts: AlertWatcher | null;
  trades: TradeJournal | null;
  backtests: BacktestRunner | null;
  pumps: PumpService | null;
  /** Null when it is not configured, undefined before the first look. */
  telegram: TelegramSender | null | undefined;
  /** `startScreener` ran: its stop is registered for the shutdown. */
  stopRegistered: boolean;
}

// Next.js may load this module more than once (instrumentation vs route handlers): keep the state on globalThis
const KEY = Symbol.for("scalp-terminal.server-runtime");
type WithRuntime = typeof globalThis & { [KEY]?: Runtime };

function runtime(): Runtime {
  const g = globalThis as WithRuntime;
  return (g[KEY] ??= {
    clock: new ClockSync({ fetchTime: fetchExchangeTime }),
    wsManagers: new Map(),
    screener: null,
    bybitOi: null,
    focus: new FocusStore(),
    oiFallback: null,
    longShort: null,
    liquidations: null,
    hints: null,
    alerts: null,
    trades: null,
    backtests: null,
    pumps: null,
    telegram: undefined,
    stopRegistered: false,
  });
}

/** The server's clock offset against Binance; the first call starts the 10 minute sync (PRD §2). */
export function serverClock(): ClockSync {
  const { clock } = runtime();
  clock.start(); // idempotent
  return clock;
}

/**
 * How late a message of `/market` came, ms, less what the clocks may be apart; null until they are compared. `!bookTicker` on
 * `/public` does not count: it comes every 5 s and need not have been sent when it says. A recording (FIXTURES=1) is old by nature.
 */
function priceLag(message: unknown): number | null {
  if (fixturesEnabled() || parseBookTicker(message)) return null;
  const sentAt = eventTimeOf(message);
  const clock = serverClock();
  const { offsetMs, rttMs } = clock.state();
  return sentAt === null || offsetMs === null ? null : Math.max(0, clock.exchangeNow() - sentAt - (rttMs ?? 0) / 2);
}

/**
 * The one screener engine of this process (PRD §3). Created on first use and kept on `globalThis`, so
 * `instrumentation.ts` and the Route Handlers get the same instance even when Next.js loads this module twice.
 */
export function screenerEngine(): ScreenerEngine {
  const rt = runtime();
  if (!rt.screener) {
    const ws = new WsManager({
      baseUrl: process.env.BINANCE_WS ?? BINANCE_WS,
      // FIXTURES=1: the recording stands in for Binance, nothing leaves the process
      createSocket: (url) => (fixturesEnabled() ? createServerSocket() : new WebSocket(url)),
      lagOf: priceLag,
      confirmLag: () => serverClock().sync(),
    });
    registerWsManager("screener", ws);
    const clock = serverClock();
    const breakout = createBreakoutScreener();
    const settings = cachedSettings();
    const rating = new RatingEngine({
      ws,
      loadHourly: async (symbol, limit) => {
        const result = await fetchBinance(
          "/fapi/v1/klines", { symbol, interval: "1h", limit: String(limit) }, { weight: klinesWeight(limit) },
        );
        if (!result.ok) throw new Error(`klines ${symbol} 1h answered ${result.error.status}`);
        return parseKlineRows(await result.response.json(), result.fetchedAt);
      },
      schedule: (job) => breakout.schedule(job),
      loadFundingInfo,
      oiChangePct: (symbol, minutes) => bybitOi().changePct(symbol, minutes) ?? oiFallback().changePct(symbol, minutes),
      // read straight from SQLite at every recalculation (every 5 s): a weight or a threshold changed in the gear applies
      // at the next one
      settings: () => {
        const { srWeights, srThresholds, takerFeeBps, directionMode, impulseMode, srCalibration } = settingsStore().get();
        return { weights: srWeights, thresholds: srThresholds, takerFeeBps, directionMode, impulseMode, calibration: srCalibration };
      },
      reversalSide: (symbol) => reversal.side(symbol),
      remoteLoads: !fixturesEnabled(),
    });
    const reversal = createReversalEngine(rating, settings);
    let alertStore: AlertStore | null = null;
    rt.alerts = new AlertWatcher({
      ws,
      store: () => (alertStore ??= new AlertStore(settingsDb())),
      loadCandles: async (symbol, tf) => {
        const limit = 2; // the last closed one and the forming one
        const result = await fetchBinance("/fapi/v1/klines", { symbol, interval: tf, limit: String(limit) }, { weight: klinesWeight(limit) });
        if (!result.ok) throw new Error(`klines ${symbol} ${tf} answered ${result.error.status}`);
        // closed by the exchange's clock when it was asked: a close alert must not take a candle's last moment for its close
        const askedAt = fixturesEnabled() ? result.fetchedAt : result.sentAt + clock.exchangeNow() - Date.now();
        return parseKlineRows(await result.response.json(), askedAt);
      },
      now: () => clock.exchangeNow(),
    });
    const liquidations = new LiquidationTracker({ ws, store: liquidationStore });
    const oiChange = (symbol: string, minutes: number) => bybitOi().changePct(symbol, minutes) ?? oiFallback().changePct(symbol, minutes);
    let tradeStore: TradeStore | null = null;
    rt.trades = new TradeJournal({
      store: () => (tradeStore ??= new TradeStore(settingsDb())),
      loadMinutes: async (symbol, startTime, limit) => {
        const result = await fetchBinance(
          "/fapi/v1/klines", { symbol, interval: "1m", startTime: String(startTime), limit: String(limit) }, { weight: klinesWeight(limit) },
        );
        if (!result.ok) throw new Error(`klines ${symbol} 1m answered ${result.error.status}`);
        return parseKlineRows(await result.response.json(), result.fetchedAt);
      },
      peers: () => rt.screener?.inPlaySymbols() ?? [],
      context: (symbol) => ({
        liquidated1m: { ...liquidations.lastMinute(symbol) }, oiPct: { 5: oiChange(symbol, 5), 15: oiChange(symbol, 15), 60: oiChange(symbol, 60) },
        funding8hPct: rating.funding8hPct(symbol), longShort: longShortRatios().ratio(symbol),
      }),
      now: () => clock.exchangeNow(),
    });
    rt.screener = new ScreenerEngine({
      ws,
      alerts: rt.alerts,
      trades: rt.trades,
      now: () => clock.exchangeNow(),
      loadListed: async () => {
        const result = await getSymbols();
        if (!result.ok) throw new Error(`exchangeInfo answered ${result.error.status}`);
        return result.value;
      },
      loadTickers: async () => {
        const result = await getTickers24h();
        if (!result.ok) throw new Error(`ticker/24hr answered ${result.error.status}`);
        return result.value;
      },
      loadColdStart: async (symbol) => {
        const { interval, limit } = DEFAULTS.screener.impulse.coldStart;
        const result = await fetchBinance(
          "/fapi/v1/klines", { symbol, interval, limit: String(limit) }, { weight: klinesWeight(limit) },
        );
        if (!result.ok) throw new Error(`klines ${symbol} answered ${result.error.status}`);
        return parseKlineRows(await result.response.json(), result.fetchedAt);
      },
      journal: (() => {
        let journal: SignalJournal | null = null;
        return (entries) => (journal ??= new SignalJournal(settingsDb())).record(entries);
      })(),
      loadImpulses: (sinceTs) => new SignalJournal(settingsDb()).since("impulse5m", sinceTs),
      loadBreakouts: (sinceTs) => new SignalJournal(settingsDb()).since("breakout15m", sinceTs),
      // nothing is loaded for them unless they can reach the chat
      slopingRetests: () => {
        const { enabled, slopingRetest } = settings().telegram;
        return enabled && slopingRetest && telegramSender() !== null;
      },
      hintJournal: (hints) => hintJournal().record(hints),
      lastHints: (sinceTs) => hintJournal().lastRaised(sinceTs),
      hintsSince: (ruleId, sinceTs) => hintJournal().since(ruleId, sinceTs),
      loadKlines,
      // a recording has no such history, and its 24h turnovers do not move with it
      ...(!fixturesEnabled() && { hourlyTurnover: (() => {
        let store: PumpCandleStore | null = null;
        return (symbol: string, from: number, hours: number) => {
          const { t0, q } = (store ??= new PumpCandleStore(settingsDb())).read(symbol, from, hours);
          return { t0, q };
        };
      })() }),
      loadHourMinutes: async (symbol, from) => {
        const limit = 60;
        const result = await fetchBinance(
          "/fapi/v1/klines", { symbol, interval: "1m", startTime: String(from), limit: String(limit) }, { weight: klinesWeight(limit) },
        );
        if (!result.ok) throw new Error(`klines ${symbol} answered ${result.error.status}`);
        return parseKlineRows(await result.response.json(), result.fetchedAt);
      },
      pumpHabit: (() => {
        let made: ReturnType<PumpService["listed"]> | null = null;
        let coins = new Map<string, PumpHabit>();
        return (symbol: string) => {
          const list = pumpService().listed(); // a new one once an hour, and while the first year loads
          if (list !== made) coins = new Map(list.rows.map(({ symbol, pumps, strong }) => [symbol, { pumps, strong }]));
          made = list;
          return list.rows.length === 0 ? undefined : (coins.get(symbol) ?? null);
        };
      })(),
      funding8hPct: (symbol) => rating.funding8hPct(symbol),
      longShortRatio: (symbol) => longShortRatios().ratio(symbol),
      impulseMode: () => settings().impulseMode,
      oiChange15m: (symbol, maxAgeMin) => bybitOi().change15mPct(symbol) ?? oiFallback().changePct(symbol, DEFAULTS.bybit.oiChangeMin, maxAgeMin),
      breakout,
      rating,
      reversal,
      focus: () => focusStore().symbols(Date.now()),
      liquidations,
    });
    let snapshots: RatingSnapshots | null = null;
    rt.screener.onEvent((event) => {
      if (event.type !== "rating") return;
      try {
        (snapshots ??= new RatingSnapshots(settingsDb())).record(event.data);
      } catch (error) {
        consoleLogger.warn("rating: snapshot write failed", { error: String(error) });
      }
    });
  }
  return rt.screener;
}

async function loadKlines(symbol: string, tf: TF | HtfTF, limit: number): Promise<Candle[]> {
  const result = await fetchBinance(
    "/fapi/v1/klines", { symbol, interval: tf, limit: String(limit) }, { weight: klinesWeight(limit) },
  );
  if (!result.ok) throw new Error(`klines ${symbol} ${tf} answered ${result.error.status}`);
  return parseKlineRows(await result.response.json(), result.fetchedAt);
}

/** Reversal Setups (PRD §10.7), with a `/market` connection of their own that opens with the first «Истощение». */
function createReversalEngine(rating: RatingEngine, settings: () => Settings): ReversalEngine {
  const ws = new WsManager<OnDemandRoute>({
    baseUrl: process.env.BINANCE_WS ?? BINANCE_WS,
    protocol: ON_DEMAND_PROTOCOL,
    createSocket: (url) => (fixturesEnabled() ? createServerSocket() : new WebSocket(url)),
  });
  registerWsManager("reversal", ws as unknown as WsManager<string>);
  const clock = serverClock();
  let journal: ReversalJournal | null = null;
  const store = () => (journal ??= new ReversalJournal(settingsDb()));
  const oiPeriodMin = tfMs(DEFAULTS.candidates.oiFallback.period) / 60_000;
  return new ReversalEngine({
    ws,
    loadKlines,
    // the fallback has whole 5-minute points only
    oiChangePct: (symbol, minutes) => bybitOi().changePct(symbol, minutes)
      ?? oiFallback().changePct(symbol, Math.max(1, Math.round(minutes / oiPeriodMin)) * oiPeriodMin),
    spreadBps: (symbol, now) => rating.spreadMedian(symbol, now),
    funding8hPct: (symbol) => rating.funding8hPct(symbol),
    riskUsdt: () => settings().riskUsdt,
    takerFeeBps: () => settings().takerFeeBps,
    weights: () => weightsOfE(settings()),
    planHistory: (side) => backtestRunner().planHistories(settings())[side],
    now: () => clock.exchangeNow(),
    journal: (entries) => store().record(entries),
    loadLatest: (sinceTs) => store().latest(sinceTs),
  });
}

function createBreakoutScreener(): BreakoutScreener {
  const ws = new WsManager<KlineRoute>({
    baseUrl: process.env.BINANCE_WS ?? BINANCE_WS,
    protocol: KLINE_PROTOCOL,
    createSocket: (url) => (fixturesEnabled() ? createServerSocket() : new WebSocket(url)),
  });
  registerWsManager("klines", ws as unknown as WsManager<string>);
  return new BreakoutScreener({
    ws,
    loadKlines,
    oiChange45m: (symbol) => {
      const minutes = DEFAULTS.screener.breakout.oiChangeMin;
      return bybitOi().changePct(symbol, minutes) ?? oiFallback().changePct(symbol, minutes);
    },
    loadOpen: (sinceTs) => new SignalJournal(settingsDb()).open("breakout15m", sinceTs),
    weightLimit: () => restLimiter.state().weightLimit1m,
    usedWeight1m: () => restLimiter.state().usedWeight1m,
  });
}

// Settings are read from SQLite; once every few seconds is plenty for a mode the trader rarely changes
const SETTINGS_READ_MS = 5000;

function cachedSettings(): () => Settings {
  let cached: { at: number; settings: Settings } | null = null;
  return () => {
    const now = Date.now();
    if (!cached || now - cached.at >= SETTINGS_READ_MS) cached = { at: now, settings: settingsStore().get() };
    return cached.settings;
  };
}

/**
 * Bybit OI for the whole screener (PRD §2, ADR-0001), one per process like the screener. With FIXTURES=1 it
 * stays off: the recording has no Bybit, and nothing may leave the process.
 */
export function bybitOi(): BybitOiService {
  const rt = runtime();
  if (!rt.bybitOi) {
    const ws = new WsManager<string>({ baseUrl: BYBIT_WS, protocol: BYBIT_PROTOCOL, createSocket: (url) => new WebSocket(url) });
    registerWsManager("bybit", ws);
    const clock = serverClock();
    rt.bybitOi = new BybitOiService({
      ws,
      now: () => clock.exchangeNow(),
      enabled: !fixturesEnabled(),
      loadBinance: async () => {
        const result = await getSymbols();
        if (!result.ok) throw new Error(`exchangeInfo answered ${result.error.status}`);
        return result.value;
      },
      loadInstruments: () => loadBybitInstruments(),
    });
  }
  return rt.bybitOi;
}

/** The `liquidations` table (PRD §8), written by the screener's tracker and read by `/api/liquidations`. */
export function liquidationStore(): LiquidationStore {
  return (runtime().liquidations ??= new LiquidationStore(settingsDb()));
}

/** The `hints` table (PRD §11.4), written by the screener and, for the browser's own rules, by `/api/hints`. */
export function hintJournal(): HintJournal {
  return (runtime().hints ??= new HintJournal(settingsDb()));
}

/** Price Alerts (PRD §13.4): the screener feeds the watcher, `/api/alerts` edits its set. */
export function alertWatcher(): AlertWatcher {
  screenerEngine();
  return runtime().alerts!;
}

/** «Журнал» of the manual plans: the screener feeds it, `/api/trades` records and reads. */
export function tradeJournal(): TradeJournal {
  screenerEngine();
  return runtime().trades!;
}

/** Backtests (PRD §12.5), one at a time; one loader for all of them, because it paces its REST requests by itself. */
export function backtestRunner(): BacktestRunner {
  const rt = runtime();
  if (!rt.backtests) {
    const runner = new BacktestRunner({
      store: () => new BacktestStore(settingsDb()),
      loader: new ArchiveLoader({ cacheDir: process.env.ARCHIVE_DIR || undefined }),
      topSymbols,
    });
    onShutdown(() => void runner.stop());
    rt.backtests = runner;
  }
  return rt.backtests;
}

/** CoinGecko for the estimated unlocks; null without a usable `COINGECKO_API_KEY` and with FIXTURES=1. */
function coinGecko(): CoinGecko | null {
  const key = process.env.COINGECKO_API_KEY?.trim();
  if (!key || fixturesEnabled()) return null;
  try {
    return new CoinGecko(key);
  } catch (error) {
    consoleLogger.warn("pumps: no estimated unlocks", { error: String(error) });
    return null;
  }
}

/** «Пампы» (PRD §10.10), one per process; with FIXTURES=1 it loads nothing. */
export function pumpService(): PumpService {
  const rt = runtime();
  if (!rt.pumps) {
    const clock = serverClock();
    let store: PumpCandleStore | null = null;
    const unlocks = new UnlockService({
      db: settingsDb, dated: new UnlockFile(process.env.UNLOCKS_FILE || "./data/unlocks.csv", consoleLogger),
      source: coinGecko(), now: () => clock.exchangeNow(), log: consoleLogger,
    });
    onShutdown(() => unlocks.stop());
    rt.pumps = new PumpService({
      unlockOf: (symbol) => unlocks.unlockOf(symbol),
      onRefreshed: (rows) => void unlocks.refresh(rows),
      store: () => (store ??= new PumpCandleStore(settingsDb())),
      listed: async () => {
        const result = await getSymbols();
        if (!result.ok) throw new Error(`exchangeInfo answered ${result.error.status}`);
        return result.value;
      },
      loadHours: async (symbol, startTime, limit) => {
        const result = await fetchBinance(
          "/fapi/v1/klines", { symbol, interval: "1h", startTime: String(startTime), limit: String(limit) }, { weight: klinesWeight(limit) },
        );
        if (!result.ok && (result.error.status === 429 || result.error.status === 418)) {
          throw new LoadPaused(Number(result.error.headers.get("Retry-After")) || 0);
        }
        if (!result.ok) throw new Error(`klines ${symbol} 1h answered ${result.error.status}`);
        return parseKlineRows(await result.response.json(), result.fetchedAt);
      },
      now: () => clock.exchangeNow(),
      enabled: !fixturesEnabled(),
      log: consoleLogger,
    });
  }
  return rt.pumps;
}

/**
 * Telegram (PRD §13.2), one sender per process; null without `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`, and with
 * FIXTURES=1, when nothing may leave the process.
 */
export function telegramSender(): TelegramSender | null {
  const rt = runtime();
  if (rt.telegram === undefined) {
    const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
    const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
    rt.telegram = token && chatId && !fixturesEnabled() ? new TelegramSender({ token, chatId, enabled: () => telegramSettings().telegram.enabled }) : null;
  }
  return rt.telegram;
}

let lastSettings: Settings | null = null;
/** The settings now; when the database does not answer, the last ones read: a fired Price Alert must not get lost with it. */
function telegramSettings(): Settings {
  try {
    lastSettings = settingsStore().get();
  } catch (error) {
    consoleLogger.warn("telegram: settings unreadable, going on with the last ones", { error: String(error) });
  }
  return lastSettings ?? defaultSettings();
}

/** Where the links in Telegram messages lead: `TERMINAL_URL`, or this machine. Telegram drops a link to a host without a dot, so not `localhost`. */
function terminalUrl(): string {
  const local = `http://127.0.0.1:${process.env.PORT || 3000}`;
  const url = process.env.TERMINAL_URL?.trim().replace(/\/+$/, "");
  if (!url) return local;
  if (/^https?:\/\//.test(url) && URL.canParse(url)) return url;
  consoleLogger.warn("telegram: TERMINAL_URL is not an http(s) address, links lead to this machine", { url });
  return local;
}

/** Focus (PRD §3): the symbols on the trader's charts, as `POST /api/focus` reported them. */
export function focusStore(): FocusStore {
  return runtime().focus;
}

/** Focus symbols that are in the list. */
export function focusSymbols(): string[] {
  const engine = screenerEngine();
  return focusStore().symbols(Date.now()).filter((s) => engine.isListed(s));
}

/** What gets the expensive data (PRD §10.1): Focus first (always evaluated as Candidates), then the Candidates. */
export function evaluatedSymbols(): string[] {
  const engine = screenerEngine();
  return evaluated(focusStore().symbols(Date.now()), engine.candidates(), (s) => engine.isListed(s));
}

/**
 * OI fallback (PRD §10.3) for Candidates and Focus without a Bybit contract, one per process. With FIXTURES=1
 * Bybit is off, so no symbol reads as absent and the fallback never asks anything.
 */
export function oiFallback(): OiFallback {
  const rt = runtime();
  if (!rt.oiFallback) {
    const clock = serverClock();
    const { period, limit } = DEFAULTS.candidates.oiFallback;
    rt.oiFallback = new OiFallback({
      wanted: evaluatedSymbols,
      absentOnBybit: (symbol) => bybitOi().live(symbol).state === "absent",
      load: async (symbol) => {
        const result = await fetchBinance("/futures/data/openInterestHist", { symbol, period, limit: String(limit) });
        if (!result.ok) throw new Error(`openInterestHist ${symbol} answered ${result.error.status}`);
        return parseOiHistRows(await result.response.json(), tfMs(period));
      },
      futuresDataUsed: () => restLimiter.state().futuresData.used,
      now: () => clock.exchangeNow(),
    });
  }
  return rt.oiFallback;
}

/** Long/short ratio of accounts (PRD §2) for Focus and Candidates, one per process; off with FIXTURES=1. */
export function longShortRatios(): LongShortRatios {
  const rt = runtime();
  if (!rt.longShort) {
    const clock = serverClock();
    rt.longShort = new LongShortRatios({
      wanted: evaluatedSymbols,
      load: async (symbol) => {
        const result = await fetchBinance(
          "/futures/data/globalLongShortAccountRatio", { symbol, period: DEFAULTS.candidates.longShort.period, limit: "1" },
        );
        if (!result.ok) throw new Error(`globalLongShortAccountRatio ${symbol} answered ${result.error.status}`);
        return parseLongShortRatio(await result.response.json());
      },
      futuresDataUsed: () => restLimiter.state().futuresData.used,
      now: () => clock.exchangeNow(),
      enabled: !fixturesEnabled(),
    });
  }
  return rt.longShort;
}

/** Starts the screener engine, Bybit OI, the OI fallback, the long/short ratios and «Пампы» (idempotent): called from `instrumentation.ts` and, as a safety net, by `/api/stream`. Not while the server stops. */
export function startScreener(): ScreenerEngine {
  const engine = screenerEngine();
  if (isStopping()) return engine;
  const rt = runtime();
  if (!rt.stopRegistered) {
    rt.stopRegistered = true;
    const telegram = telegramSender();
    if (telegram) engine.onEvent(new TelegramNotifier({ sender: telegram, settings: telegramSettings, baseUrl: terminalUrl() }).handle);
    onShutdown(() => {
      telegram?.stop();
      for (const part of [engine, bybitOi(), oiFallback(), longShortRatios(), pumpService()]) part.stop();
    });
  }
  engine.start();
  bybitOi().start();
  oiFallback().start();
  longShortRatios().start();
  pumpService().start();
  return engine;
}

/** Lets `/api/health` report a server-side WebSocket manager. */
export function registerWsManager(name: string, manager: Pick<WsManager<string>, "health">): void {
  runtime().wsManagers.set(name, manager);
}

export function wsHealth(): WsHealth[] {
  return [...runtime().wsManagers].flatMap(([name, m]) => m.health().map((h) => ({ name, ...h })));
}
