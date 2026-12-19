import { consoleLogger, type Logger } from "@/lib/log";
import { normalizeFunding8h } from "@/lib/exchange/binance/funding";
import {
  aggTradeStreamName, markPriceStreamName, parseMarketEvent, tickerStreamName,
} from "@/lib/exchange/binance/market-stream";
import { backoffDelayMs, type WsManager } from "@/lib/ws/ws-manager";
import type { AggTrade } from "./agg-delta";
import { LatencyStats, type LatencySummary } from "./latency-stats";

export interface TickerSnapshot {
  /** Last trade price from `@aggTrade` (PRD §5), null until the first trade arrives. */
  lastPrice: number | null;
  changePct24h: number | null;
  markPrice: number | null;
  /** Raw funding rate of the current interval. */
  fundingRate: number | null;
  fundingIntervalH: number | null;
  /** Rate normalised to 8 h; null while the symbol's interval is unknown. */
  funding8h: number | null;
  /** Exchange time of the next funding charge, ms. */
  nextFundingTime: number | null;
}

const EMPTY: TickerSnapshot = {
  lastPrice: null, changePct24h: null, markPrice: null, fundingRate: null,
  fundingIntervalH: null, funding8h: null, nextFundingTime: null,
};

export interface LiveTickerOptions {
  symbol: string;
  stream: Pick<WsManager, "subscribe">;
  /** Funding interval of the symbol in hours (from the cached `fundingInfo`, PRD §2). */
  fetchFundingInterval: () => Promise<number>;
  log?: Logger;
  /** Our clock, ms; injectable for tests. */
  now?: () => number;
}

/**
 * Header numbers and the price line of one symbol: last trade (`@aggTrade`), mark price and funding
 * (`@markPrice@1s`) and the 24h change (`@ticker`), all on the existing `/market` socket.
 * A plain observable store, so a 10 Hz trade stream re-renders only the components that read it.
 */
export class LiveTicker {
  private current: TickerSnapshot = EMPTY;
  private readonly listeners = new Set<() => void>();
  private readonly tradeListeners = new Set<(trade: AggTrade) => void>();
  private unsubscribe: (() => void) | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  /** Bumped by every start, so a request left over from an earlier start cannot update or retry. */
  private generation = 0;
  private readonly log: Logger;
  private readonly latencyStats = new LatencyStats();

  constructor(private readonly opts: LiveTickerOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  start(): void {
    this.stopped = false; // React strict mode runs effect, cleanup, effect again on the same instance
    this.generation++;
    const { symbol, stream } = this.opts;
    this.unsubscribe = stream.subscribe(
      "market",
      [aggTradeStreamName(symbol), markPriceStreamName(symbol), tickerStreamName(symbol)],
      (message) => this.handleMessage(message),
    );
    void this.loadFundingInterval(0, this.generation);
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Price latency of this symbol's trades (PRD §15), `offsetMs` = exchange clock minus ours. */
  latency(offsetMs = 0): LatencySummary | null {
    return this.latencyStats.summary(offsetMs);
  }

  /** Same object until something changes, as `useSyncExternalStore` requires. */
  snapshot = (): TickerSnapshot => this.current;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Every aggTrade that carries size and side, for the delta cross-check (PRD §8); no snapshot change involved. */
  subscribeTrades = (listener: (trade: AggTrade) => void): (() => void) => {
    this.tradeListeners.add(listener);
    return () => this.tradeListeners.delete(listener);
  };

  private update(patch: Partial<TickerSnapshot>): void {
    const next = { ...this.current, ...patch };
    const rate = next.fundingRate;
    const interval = next.fundingIntervalH;
    next.funding8h = rate !== null && interval !== null ? normalizeFunding8h(rate, interval) : null;
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }

  private handleMessage(message: unknown): void {
    if (this.stopped) return;
    const event = parseMarketEvent(message);
    if (!event || event.symbol !== this.opts.symbol) return;
    switch (event.kind) {
      case "aggTrade":
        this.latencyStats.add((this.opts.now ?? Date.now)() - event.eventTime);
        if (event.trade) {
          const trade = { ...event.trade, time: event.time, price: event.price };
          for (const listener of [...this.tradeListeners]) listener(trade);
        }
        this.update({ lastPrice: event.price });
        break;
      case "markPrice":
        this.update({ markPrice: event.markPrice, fundingRate: event.fundingRate, nextFundingTime: event.nextFundingTime });
        break;
      case "ticker": this.update({ changePct24h: event.changePct24h }); break;
    }
  }

  private async loadFundingInterval(attempt: number, generation: number): Promise<void> {
    try {
      const hours = await this.opts.fetchFundingInterval();
      if (!this.stopped && generation === this.generation) this.update({ fundingIntervalH: hours });
    } catch (error) {
      if (this.stopped || generation !== this.generation) return;
      // Funding stays «—» rather than a wrong 8 h rate for a 4 h symbol
      this.log.warn("ticker: funding interval unavailable, retrying", { symbol: this.opts.symbol, error: String(error) });
      this.retryTimer = setTimeout(() => void this.loadFundingInterval(attempt + 1, generation), backoffDelayMs(attempt));
    }
  }
}
