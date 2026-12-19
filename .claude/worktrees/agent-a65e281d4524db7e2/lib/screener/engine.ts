import { DEFAULTS } from "@/config/defaults";
import type { SymbolInfo } from "@/lib/exchange/binance/symbols";
import { parseMiniTickerFrame, type Ticker24h } from "@/lib/exchange/binance/tickers";
import { consoleLogger, type Logger } from "@/lib/log";
import type { WsManager } from "@/lib/ws/ws-manager";
import type { TickerRow, TickersEvent } from "./events";
import { PriceRing } from "./price-ring";

export interface ScreenerEngineOptions {
  /** The server's WebSocket manager; the engine subscribes `!miniTicker@arr` on its `market` route. */
  ws: WsManager;
  /** Symbols of the list (TRADING USDT-M crypto perpetuals, not the GLOSSARY «Universe»), from the cached exchangeInfo. */
  loadListed: () => Promise<SymbolInfo[]>;
  /** `ticker/24hr` for all symbols: start-up numbers before the first stream frame. */
  loadTickers: () => Promise<Ticker24h[]>;
  /** Exchange time in ms (local clock plus the measured offset). */
  now: () => number;
  log?: Logger;
}

interface SymbolState {
  ring: PriceRing;
  last: number | null;
  change24hPct: number;
  quoteVolume24h: number;
  /** The row last sent to listeners, to emit only what changed. */
  emitted: TickerRow | null;
}

const CFG = DEFAULTS.screener;

const round = (x: number, decimals: number) => {
  const f = 10 ** decimals;
  return Math.round(x * f) / f;
};

const sameRow = (a: TickerRow | null, b: TickerRow) =>
  a !== null &&
  a.last === b.last &&
  a.change5mPct === b.change5mPct &&
  a.change24hPct === b.change24hPct &&
  a.quoteVolume24h === b.quoteVolume24h;

/**
 * The server contour's heart (PRD §3): one `!miniTicker@arr` subscription for the whole market, a
 * per-second price ring per symbol, and a once-a-second `tickers` event with the rows that changed.
 * Later tickets hang the Impulse, Breakout and rating on the same buffers.
 */
export class ScreenerEngine {
  private readonly states = new Map<string, SymbolState>();
  private listed: Set<string> | null = null;
  private readonly listeners = new Set<(event: TickersEvent) => void>();
  private readonly log: Logger;
  private started = false;
  private unsubscribe: (() => void) | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private listedTimer: ReturnType<typeof setTimeout> | null = null;
  private tickersTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: ScreenerEngineOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  /** Idempotent: the first call opens the stream and starts the loops, later calls do nothing. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribe = this.opts.ws.subscribe("market", ["!miniTicker@arr"], (message) => this.onFrame(message));
    this.tickTimer = setInterval(() => this.tick(), DEFAULTS.stream.tickersMs);
    void this.refreshListed();
    void this.seedTickers();
    this.log.info("screener: started");
  }

  stop(): void {
    this.started = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const timer of [this.listedTimer, this.tickersTimer]) if (timer) clearTimeout(timer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.listedTimer = this.tickersTimer = this.tickTimer = null;
  }

  /** Every row of the list as of now (the SSE `snapshot`). */
  snapshot(): TickersEvent {
    const ts = this.opts.now();
    const sec = Math.floor(ts / 1000);
    const tickers: TickerRow[] = [];
    for (const [symbol, state] of this.states) {
      const row = this.rowOf(symbol, state, sec);
      if (row) tickers.push(row);
    }
    return { ts, tickers };
  }

  /** Called once a second with the rows that changed; returns the unsubscribe function. */
  onTickers(listener: (event: TickersEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  stats(): { started: boolean; symbols: number } {
    return { started: this.started, symbols: this.listed?.size ?? 0 };
  }

  private state(symbol: string): SymbolState {
    let state = this.states.get(symbol);
    if (!state) {
      state = { ring: new PriceRing(CFG.priceBufferSec), last: null, change24hPct: 0, quoteVolume24h: 0, emitted: null };
      this.states.set(symbol, state);
    }
    return state;
  }

  private onFrame(message: unknown): void {
    const items = parseMiniTickerFrame(message);
    if (!items) return;
    for (const t of items) {
      const state = this.state(t.symbol);
      state.last = t.last;
      state.change24hPct = t.open24h === 0 ? 0 : (t.last / t.open24h - 1) * 100;
      state.quoteVolume24h = t.quoteVolume24h;
    }
  }

  /** The row of a symbol, or null when it is not in the list yet (no symbol list yet, not listed, no price). */
  private rowOf(symbol: string, state: SymbolState, sec: number): TickerRow | null {
    if (!this.listed?.has(symbol) || state.last === null) return null;
    const change5m = state.ring.changePct(sec, CFG.change5mSec);
    return {
      symbol,
      last: state.last,
      change5mPct: change5m === null ? null : round(change5m, 3),
      change24hPct: round(state.change24hPct, 3),
      quoteVolume24h: Math.round(state.quoteVolume24h),
    };
  }

  /** Once a second: record every price in its ring (unchanged symbols carry over) and publish the changed rows. */
  private tick(): void {
    const ts = this.opts.now();
    const sec = Math.floor(ts / 1000);
    const changed: TickerRow[] = [];
    for (const [symbol, state] of this.states) {
      // TradFi, stablecoins and quarterlies are in the feed but not in the list: no history for them
      if (state.last === null || !this.listed?.has(symbol)) continue;
      state.ring.push(sec, state.last);
      const row = this.rowOf(symbol, state, sec);
      if (row && !sameRow(state.emitted, row)) {
        state.emitted = row;
        changed.push(row);
      }
    }
    // Sent every second even when nothing changed: a heartbeat with a fresh `ts` (PRD §10.5)
    for (const listener of this.listeners) {
      try {
        listener({ ts, tickers: changed });
      } catch (error) {
        this.log.warn("screener: listener failed", { error: String(error) });
      }
    }
  }

  private async refreshListed(): Promise<void> {
    let delayMs = CFG.loadRetrySec * 1000;
    try {
      const symbols = await this.opts.loadListed();
      this.listed = new Set(symbols.map((s) => s.symbol));
      for (const state of this.states.values()) state.emitted = null; // a changed list re-sends everything
      delayMs = DEFAULTS.rest.exchangeInfoCacheMin * 60_000;
      this.log.info("screener: list loaded", { symbols: this.listed.size });
    } catch (error) {
      this.log.warn("screener: exchangeInfo load failed, retrying", { error: String(error) });
    }
    if (this.started) this.listedTimer = setTimeout(() => void this.refreshListed(), delayMs);
  }

  private async seedTickers(): Promise<void> {
    try {
      for (const t of await this.opts.loadTickers()) {
        const state = this.state(t.symbol);
        if (state.last !== null) continue; // the live stream is newer
        state.last = t.last;
        state.change24hPct = t.change24hPct;
        state.quoteVolume24h = t.quoteVolume24h;
      }
    } catch (error) {
      this.log.warn("screener: 24h tickers load failed, retrying", { error: String(error) });
      if (this.started) this.tickersTimer = setTimeout(() => void this.seedTickers(), CFG.loadRetrySec * 1000);
    }
  }
}
