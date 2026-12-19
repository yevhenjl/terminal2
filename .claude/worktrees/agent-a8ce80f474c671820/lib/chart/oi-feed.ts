import { DEFAULTS } from "@/config/defaults";
import { consoleLogger, type Logger } from "@/lib/log";
import type { OIPoint } from "@/lib/types";
import { backoffDelayMs } from "@/lib/ws/ws-manager";

const DAY_MS = 86_400_000;
const PRICE_RETRY_MS = 1000;

export interface OiSnapshot {
  /** History and live points on the candle grid, ascending. */
  points: OIPoint[];
  /** The first history page is in. */
  loaded: boolean;
  /** Nothing older exists (Binance keeps ~30 days): the pane shows «нет данных» beyond it. */
  exhausted: boolean;
}

export interface OiFeedOptions {
  symbol: string;
  /** The chart timeframe, ms: live points sit on its candles. */
  candleMs: number;
  /** Period of Binance's series, ms (the chart timeframe, but 5m on the 1m chart). */
  stepMs: number;
  /** Aligned points of one `/api/oi` page: the latest, or with `endTime` those up to it. */
  fetchHistory: (endTime?: number) => Promise<OIPoint[]>;
  /** `/api/oi/live`: open interest in coins. */
  fetchLive: () => Promise<{ oi: number }>;
  /** Mark price for coins → USDT; null while unknown. */
  getPrice: () => number | null;
  /** Exchange time now, ms. */
  now: () => number;
  log?: Logger;
}

/**
 * Data of the OI pane (PRD §8): `openInterestHist` pages (first the latest, then older ones on demand)
 * plus a live point refreshed every `oi.livePollSec` from `/fapi/v1/openInterest` × mark price. The live
 * point belongs to the forming candle; when a candle closes its last live value stays. Where history
 * and live cover one candle, history wins. A plain observable store, like `LiveTicker`.
 */
export class OiFeed {
  private history: OIPoint[] = [];
  private readonly live = new Map<number, OIPoint>();
  private current: OiSnapshot = { points: [], loaded: false, exhausted: false };
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private priceRetry: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private livePending = false;
  private loadingOlder = false;
  private olderFailures = 0;
  private olderRetryAt = 0;
  private readonly log: Logger;

  constructor(private readonly opts: OiFeedOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  start(): void {
    this.stopped = false; // React strict mode runs effect, cleanup, effect again on the same instance
    void this.loadFirstPage();
    void this.pollLive();
    this.timer = setInterval(() => void this.pollLive(), DEFAULTS.oi.livePollSec * 1000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.priceRetry) clearTimeout(this.priceRetry);
    this.timer = this.retryTimer = this.priceRetry = null;
  }

  /** Same object until something changes, as `useSyncExternalStore` requires. */
  snapshot = (): OiSnapshot => this.current;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Scroll-left paging: the page of points before the oldest loaded one. One request at a time; an empty
   * page, or an oldest point already at the 30-day edge, means no more data; a failure pauses for a backoff.
   */
  async loadOlder(): Promise<void> {
    const first = this.history[0];
    const { loaded, exhausted } = this.current;
    if (!first || !loaded || exhausted || this.loadingOlder || this.stopped || this.opts.now() < this.olderRetryAt) return;
    if (first.t - this.opts.stepMs < this.opts.now() - DEFAULTS.oi.historyDays * DAY_MS) {
      this.publish({ exhausted: true });
      return;
    }
    this.loadingOlder = true;
    try {
      const page = await this.opts.fetchHistory(first.t);
      if (this.stopped) return;
      this.olderFailures = 0;
      const boundary = this.history[0].t;
      const older = page.filter((p) => p.t < boundary);
      // Done before telling listeners, who may ask for the next page right away
      this.loadingOlder = false;
      if (older.length === 0) {
        this.publish({ exhausted: true });
        return;
      }
      this.history = [...older, ...this.history];
      this.publish({});
    } catch (error) {
      if (this.stopped) return;
      this.log.warn("oi: older history request failed", { symbol: this.opts.symbol, error: String(error) });
      this.olderRetryAt = this.opts.now() + backoffDelayMs(this.olderFailures++);
    } finally {
      this.loadingOlder = false;
    }
  }

  private async loadFirstPage(): Promise<void> {
    for (let attempt = 0; !this.stopped; attempt++) {
      try {
        const page = await this.opts.fetchHistory();
        if (this.stopped) return;
        this.history = page;
        this.publish({ loaded: true });
        return;
      } catch (error) {
        if (this.stopped) return;
        this.log.warn("oi: history request failed, retrying", { symbol: this.opts.symbol, error: String(error) });
        await new Promise<void>((resolve) => { this.retryTimer = setTimeout(resolve, backoffDelayMs(attempt)); });
      }
    }
  }

  private async pollLive(): Promise<void> {
    if (this.livePending || this.stopped) return;
    this.livePending = true;
    try {
      const { oi } = await this.opts.fetchLive();
      const price = this.opts.getPrice();
      if (this.stopped) return;
      if (price === null) {
        // No USDT value without a price (the ticker has not spoken yet): look again soon, not in 10 s
        this.priceRetry = setTimeout(() => void this.pollLive(), PRICE_RETRY_MS);
        return;
      }
      const { candleMs } = this.opts;
      const t = Math.floor(this.opts.now() / candleMs) * candleMs;
      this.live.set(t, { t, oi, oiUsdt: oi * price });
      this.publish({});
    } catch (error) {
      if (!this.stopped) this.log.warn("oi: live request failed", { symbol: this.opts.symbol, error: String(error) });
    } finally {
      this.livePending = false;
    }
  }

  private publish(patch: Partial<Omit<OiSnapshot, "points">>): void {
    const byT = new Map<number, OIPoint>(this.live);
    for (const p of this.history) byT.set(p.t, p);
    this.current = {
      ...this.current, ...patch, points: [...byT.values()].sort((a, b) => a.t - b.t),
    };
    for (const listener of [...this.listeners]) listener();
  }
}
