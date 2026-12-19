import { z } from "zod";
import { ClockSync } from "@/lib/clock/clock-sync";
import { createServerSocket } from "@/lib/fixtures/server-socket";
import { fixturesEnabled } from "@/lib/fixtures/server";
import { fetchBinance } from "@/lib/exchange/binance/rest";
import { BINANCE_WS } from "@/lib/exchange/binance/ws-endpoint";
import { klinesWeight, parseKlineRows } from "@/lib/exchange/binance/klines";
import { DEFAULTS } from "@/config/defaults";
import { ScreenerEngine } from "@/lib/screener/engine";
import { BreakoutScreener, KLINE_PROTOCOL, type KlineRoute } from "@/lib/screener/breakout-screener";
import { restLimiter } from "@/lib/exchange/binance/rate-limiter";
import type { TF } from "@/lib/types";
import type { ImpulseMode } from "@/lib/screener/impulse";
import { SignalJournal } from "@/lib/signals/journal";
import { BYBIT_WS } from "@/lib/exchange/bybit/rest";
import { WsManager } from "@/lib/ws/ws-manager";
import { BYBIT_PROTOCOL, BybitOiService, loadBybitInstruments } from "./bybit-oi";
import type { WsHealth } from "./health";
import { getSymbols, getTickers24h } from "./market-data";
import { settingsDb, settingsStore } from "./settings-store";

const timeResponse = z.object({ serverTime: z.number() });

/**
 * Exchange time for the clock sync. With FIXTURES=1 there is no exchange: its clock is ours, so
 * the offset stays 0 instead of showing the age of the recording as a clock warning.
 */
export async function fetchExchangeTime(): Promise<number> {
  if (fixturesEnabled()) return Date.now();
  const result = await fetchBinance("/fapi/v1/time", {});
  if (!result.ok) throw new Error(`/fapi/v1/time answered ${result.error.status}`);
  return timeResponse.parse(await result.response.json()).serverTime;
}

interface Runtime {
  clock: ClockSync;
  wsManagers: Map<string, Pick<WsManager<string>, "health">>;
  screener: ScreenerEngine | null;
  bybitOi: BybitOiService | null;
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
  });
}

/** The server's clock offset against Binance; the first call starts the 10 minute sync (PRD §2). */
export function serverClock(): ClockSync {
  const { clock } = runtime();
  clock.start(); // idempotent
  return clock;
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
    });
    registerWsManager("screener", ws);
    const clock = serverClock();
    const breakout = createBreakoutScreener();
    rt.screener = new ScreenerEngine({
      ws,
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
      impulseMode: cachedImpulseMode(),
      oiChange15m: (symbol) => bybitOi().change15mPct(symbol),
      breakout,
    });
  }
  return rt.screener;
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
    loadKlines: async (symbol: string, tf: TF, limit: number) => {
      const result = await fetchBinance(
        "/fapi/v1/klines", { symbol, interval: tf, limit: String(limit) }, { weight: klinesWeight(limit) },
      );
      if (!result.ok) throw new Error(`klines ${symbol} ${tf} answered ${result.error.status}`);
      return parseKlineRows(await result.response.json(), result.fetchedAt);
    },
    oiChange45m: (symbol) => bybitOi().changePct(symbol, DEFAULTS.screener.breakout.oiChangeMin),
    loadOpen: (sinceTs) => new SignalJournal(settingsDb()).open("breakout15m", sinceTs),
    weightLimit: () => restLimiter.state().weightLimit1m,
    usedWeight1m: () => restLimiter.state().usedWeight1m,
  });
}

// Settings are read from SQLite; once every few seconds is plenty for a mode the trader rarely changes
const SETTINGS_READ_MS = 5000;

function cachedImpulseMode(): () => ImpulseMode {
  let cached: { at: number; mode: ImpulseMode } | null = null;
  return () => {
    const now = Date.now();
    if (!cached || now - cached.at >= SETTINGS_READ_MS) cached = { at: now, mode: settingsStore().get().impulseMode };
    return cached.mode;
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

/** Starts the screener engine and Bybit OI (idempotent): called from `instrumentation.ts` and, as a safety net, by `/api/stream`. */
export function startScreener(): ScreenerEngine {
  const engine = screenerEngine();
  engine.start();
  bybitOi().start();
  return engine;
}

/** Lets `/api/health` report a server-side WebSocket manager. */
export function registerWsManager(name: string, manager: Pick<WsManager<string>, "health">): void {
  runtime().wsManagers.set(name, manager);
}

export function wsHealth(): WsHealth[] {
  return [...runtime().wsManagers].flatMap(([name, m]) => m.health().map((h) => ({ name, ...h })));
}
