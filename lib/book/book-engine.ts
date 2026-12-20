import { DEFAULTS } from "@/config/defaults";
import { parseBybitDelta } from "@/lib/exchange/bybit/orderbook";
import type { WsManager } from "@/lib/ws/ws-manager";
import { aggregateBins, binStep, type Aggregated } from "./bins";
import { BybitBook, type BybitSnapshot } from "./bybit-book";

const CFG = DEFAULTS.book.bybit;
/** The one connection the browser's book uses. */
export const BOOK_ROUTE = "book";

/** `/api/bybit-symbol`: where the chart's Binance symbol lives on Bybit. */
export type BybitSymbolAnswer = { state: "ok"; bybitSymbol: string; qtyMultiplier: number } | { state: "absent" };

/**
 * `loading`: mapping, subscription or the first sync in progress. `live`: the strip shows the exchange's book.
 * `resyncing`: a gap or a reconnect dropped the book, a fresh snapshot is on its way. `absent`: the symbol has no
 * Bybit contract. `unavailable`: Bybit cannot be read now («нет данных», ADR-0001); retried.
 */
export type BookStatus = "idle" | "loading" | "live" | "resyncing" | "absent" | "unavailable";

export interface BookEngineOptions {
  ws: WsManager<string>;
  /** Throws when the mapping cannot be loaded now. */
  fetchSymbol(symbol: string, signal: AbortSignal): Promise<BybitSymbolAnswer>;
  fetchSnapshot(bybitSymbol: string, signal: AbortSignal): Promise<BybitSnapshot>;
  /** Status changes and book changes, for the owner to re-aggregate. */
  onChange(): void;
}

export interface BookView {
  /** Visible price range of the chart, chart units. */
  from: number;
  to: number;
  heightPx: number;
  /** The chart symbol's tickSize, decimal text. */
  tickSize: string;
  /** ATR(14) of the chart's timeframe, for the distance of a Wall in ATR (PRD §6). */
  atr?: number | null;
  /** Average 1m turnover over the last hour, USDT, for a Wall's absorb time. */
  qvPerMin?: number | null;
}

/** One exchange's own frame (the tests of this engine read it; the strip gets `OrderBook`'s `BookFrame`). */
export interface BybitFrame extends Aggregated {
  symbol: string;
  status: BookStatus;
  step: number;
  /** Lowest bid and highest ask of the snapshot in chart units: past them the book is unknown (drawn dashed). */
  coverage: { bid: number | null; ask: number | null };
  /** Exchange time of the book, ms; 0 before the first snapshot. */
  ts: number;
}

type Timer = ReturnType<typeof setTimeout>;

/**
 * The browser's Bybit full book for one chart symbol (PRD §2, §6; ADR-0001): maps the symbol, subscribes
 * `orderbook.full.{bybitSymbol}`, buffers the deltas, lays the REST snapshot (`/api/depth`) under them and keeps the
 * book live; a missed delta, `u` = 1 or a reconnect starts the sync over. Runs inside the book Web Worker.
 */
export class BybitBookEngine {
  private symbol = "";
  private bybit: { symbol: string; qtyMultiplier: number } | null = null;
  private book = new BybitBook();
  private statusValue: BookStatus = "idle";
  private controller: AbortController | null = null;
  private unsubscribe: (() => void) | null = null;
  private offReconnect: (() => void) | null = null;
  private snapshotInFlight = false;
  private retryTimer: Timer | null = null;
  private resyncTimer: Timer | null = null;

  constructor(private readonly opts: BookEngineOptions) {}

  status(): BookStatus {
    return this.statusValue;
  }

  /** Follows `symbol` (a Binance symbol); the previous one is let go. */
  open(symbol: string): void {
    if (symbol === this.symbol) return;
    this.close();
    this.symbol = symbol;
    this.setStatus("loading");
    void this.start();
  }

  close(): void {
    this.controller?.abort();
    this.controller = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.offReconnect?.();
    this.offReconnect = null;
    this.clearTimers();
    this.symbol = "";
    this.bybit = null;
    this.book = new BybitBook();
    this.snapshotInFlight = false;
    this.statusValue = "idle";
  }

  /** The live book with its price divisor (Bybit price ÷ it = chart price), or null while not live. */
  liveBook(): { book: BybitBook; priceDiv: number } | null {
    return this.book.state() === "live" && this.bybit ? { book: this.book, priceDiv: this.bybit.qtyMultiplier } : null;
  }

  /** Drops the book and syncs it again from a fresh snapshot (PRD §15: the tab was hidden). */
  rebuild(): void {
    this.resync();
  }

  /** The book in bins of the view (PRD §6 «Агрегация»). */
  frame(view: BookView): BybitFrame {
    const step = binStep(view.from, view.to, view.heightPx, DEFAULTS.book.strip.binPx, view.tickSize);
    const div = this.bybit?.qtyMultiplier ?? 1;
    const live = this.book.state() === "live" && this.bybit !== null;
    const { bins, maxUsdt } = live
      ? aggregateBins(this.book, { from: view.from, to: view.to, step, priceDiv: div })
      : { bins: [], maxUsdt: 0 };
    const cov = this.book.coverageBounds();
    return {
      symbol: this.symbol, status: this.statusValue, step, bins, maxUsdt, ts: live ? this.book.ts() : 0,
      coverage: live ? { bid: cov.bid === null ? null : cov.bid / div, ask: cov.ask === null ? null : cov.ask / div } : { bid: null, ask: null },
    };
  }

  private async start(): Promise<void> {
    const symbol = this.symbol;
    const controller = new AbortController();
    this.controller = controller;
    let answer: BybitSymbolAnswer;
    try {
      answer = await this.opts.fetchSymbol(symbol, controller.signal);
    } catch {
      if (controller.signal.aborted) return;
      this.setStatus("unavailable");
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (this.symbol === symbol) void this.start();
      }, CFG.retrySec * 1000);
      return;
    }
    if (controller.signal.aborted) return;
    if (answer.state === "absent") {
      this.setStatus("absent");
      return;
    }
    this.bybit = { symbol: answer.bybitSymbol, qtyMultiplier: answer.qtyMultiplier };
    const topic = `orderbook.full.${answer.bybitSymbol}`;
    this.unsubscribe = this.opts.ws.subscribe(BOOK_ROUTE, [topic], (message) => this.onMessage(topic, message));
    // the deltas missed while the socket was down cannot be recovered: start over
    const offReconnected = this.opts.ws.onReconnected(() => this.resync());
    // a socket that keeps failing (route `down`) is «нет данных» until it comes back
    // a lost socket freezes the book: it is dropped at once rather than shown as current, and synced again after the
    // reconnect; a socket that keeps failing (route `down`) is «нет данных» until it comes back
    const offStatus = this.opts.ws.onStatus((_route, status) => {
      if (status === "reconnecting" || status === "connecting") this.resync();
      if (status === "down") this.setStatus("unavailable");
    });
    this.offReconnect = () => { offReconnected(); offStatus(); };
    this.armResync();
  }

  private onMessage(topic: string, message: unknown): void {
    const delta = parseBybitDelta(message, topic);
    if (!delta) return;
    const wasLive = this.book.state() === "live";
    const action = this.book.onDelta(delta);
    if (action === "fetchSnapshot") {
      if (wasLive) this.setStatus("resyncing");
      this.requestSnapshot(0);
      return;
    }
    if (this.book.state() === "live") {
      if (!wasLive) this.becameLive();
      return;
    }
    const pending = this.book.tryPending();
    if (pending === "live") this.becameLive();
    else if (pending === "stale") this.requestSnapshot(CFG.snapshotRetryMs);
    // the first deltas are in the buffer: now a snapshot can be laid under them
    else if (pending === "none") this.requestSnapshot(0);
  }

  private becameLive(): void {
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    this.resyncTimer = null;
    this.setStatus("live");
  }

  /** Drops the book and syncs again (a reconnect, or no sync within `resyncSec`). */
  private resync(): void {
    if (!this.bybit) return;
    this.book.reset();
    if (this.statusValue === "live") this.setStatus("resyncing");
    this.armResync();
  }

  /** While not live: one snapshot request at a time; a request that does not make the book live within `resyncSec` is made again. */
  private requestSnapshot(delayMs: number): void {
    if (this.snapshotInFlight || this.retryTimer) return;
    if (delayMs > 0) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.requestSnapshot(0);
      }, delayMs);
      return;
    }
    const bybit = this.bybit;
    const controller = this.controller;
    if (!bybit || !controller) return;
    this.snapshotInFlight = true;
    this.armResync();
    // a hung request must not hold off the next try for long
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), CFG.snapshotTimeoutSec * 1000);
    const signal = AbortSignal.any([controller.signal, timeout.signal]);
    this.opts.fetchSnapshot(bybit.symbol, signal).finally(() => clearTimeout(timer)).then(
      (snapshot) => {
        if (controller.signal.aborted || this.bybit !== bybit) return;
        this.snapshotInFlight = false;
        const fit = this.book.onSnapshot(snapshot);
        if (fit === "live") this.becameLive();
        else if (fit === "stale") this.requestSnapshot(CFG.snapshotRetryMs);
        this.opts.onChange();
      },
      () => {
        if (controller.signal.aborted || this.bybit !== bybit) return;
        this.snapshotInFlight = false;
        // a timed-out request is simply asked again; a refused one is «нет данных» and waits `retrySec`
        if (timeout.signal.aborted) {
          this.requestSnapshot(0);
          return;
        }
        this.setStatus("unavailable");
        this.requestSnapshot(CFG.retrySec * 1000);
      },
    );
  }

  private armResync(): void {
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    this.resyncTimer = setTimeout(() => {
      this.resyncTimer = null;
      if (this.book.state() === "live" || !this.bybit) return;
      // no snapshot fitted the stream in time (or no delta came at all): ask again, unless the socket is down anyway
      if (this.opts.ws.getStatus(BOOK_ROUTE) === "open") this.requestSnapshot(0);
      this.armResync();
    }, CFG.resyncSec * 1000);
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    this.retryTimer = this.resyncTimer = null;
  }

  private setStatus(status: BookStatus): void {
    if (status === this.statusValue) return;
    this.statusValue = status;
    this.opts.onChange();
  }
}
