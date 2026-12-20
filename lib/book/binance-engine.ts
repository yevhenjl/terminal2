import { DEFAULTS } from "@/config/defaults";
import { parseBinanceDepthMessage } from "@/lib/exchange/binance/depth";
import type { WsManager } from "@/lib/ws/ws-manager";
import { BinanceBook, type BinanceSnapshot } from "./binance-book";
import type { BookStatus } from "./book-engine";

const CFG = DEFAULTS.book.binance;

/** The one connection of the Binance book: the combined `/public/stream` socket (every message names its stream). */
export const BINANCE_BOOK_ROUTE = "binance-book";

/** `depth`: `@depth@100ms` + `/fapi/v1/depth`. `rpi`: `@rpiDepth@500ms` + `/fapi/v1/rpiDepth` (the book with RPI orders). */
export type BinanceBookKind = "depth" | "rpi";

export interface BinanceEngineOptions {
  ws: WsManager<string>;
  fetchSnapshot(symbol: string, kind: BinanceBookKind, signal: AbortSignal): Promise<BinanceSnapshot>;
  onChange(): void;
}

type Timer = ReturnType<typeof setTimeout>;

/** One synchronised book: its stream, its snapshot requests and their timers. */
class Feed {
  readonly book = new BinanceBook();
  status: BookStatus = "loading";
  inFlight = false;
  /** The snapshot request in flight: aborted when the feed stops or starts over. */
  request: AbortController | null = null;
  retryTimer: Timer | null = null;
  resyncTimer: Timer | null = null;
  /** Pause before the next try after a stale snapshot; doubles up to `staleRetryMaxMs`, reset when live. */
  staleDelayMs: number = CFG.snapshotRetryMs;
  /** When the edge check last ran, and when it last started a sync over (ms). */
  edgeCheckedAt = 0;
  edgeResyncAt = 0;
  unsubscribe: (() => void) | null = null;
  constructor(readonly kind: BinanceBookKind, readonly stream: string) {}

  /** Drops the pending request and the retry timer (not the resync timer). */
  cancelRequest(): void {
    this.request?.abort();
    this.request = null;
    this.inFlight = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  clearTimers(): void {
    this.cancelRequest();
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    this.resyncTimer = null;
  }
}

/**
 * The browser's Binance book for one chart symbol (PRD §2 «Локальная книга заявок», §6): subscribes
 * `<symbol>@depth@100ms` (and `@rpiDepth@500ms` while the RPI layer is on), buffers the events, lays the
 * 1000-level snapshot from `/api/depth` under them and keeps the book live; a break in the `pu` chain, a
 * reconnect or `rebuild()` (the tab came back) starts the sync over. Runs inside the book Web Worker next to the
 * Bybit engine.
 */
export class BinanceBookEngine {
  private symbol = "";
  private controller: AbortController | null = null;
  private feeds = new Map<BinanceBookKind, Feed>();
  private offSocket: (() => void) | null = null;
  private rpi = false;

  constructor(private readonly opts: BinanceEngineOptions) {}

  /** Status of the main (`depth`) book. */
  status(): BookStatus {
    return this.feeds.get("depth")?.status ?? "idle";
  }

  /** The live book of `kind`, or null. */
  book(kind: BinanceBookKind): BinanceBook | null {
    const feed = this.feeds.get(kind);
    return feed && feed.status === "live" && feed.book.state() === "live" ? feed.book : null;
  }

  open(symbol: string): void {
    if (symbol === this.symbol) return;
    this.close();
    this.symbol = symbol;
    this.controller = new AbortController();
    const resyncAll = () => { for (const feed of this.feeds.values()) this.resync(feed); };
    const offReconnected = this.opts.ws.onReconnected(resyncAll);
    // a lost socket freezes the book: it is dropped at once and synced again after the reconnect (as for Bybit)
    const offStatus = this.opts.ws.onStatus((_route, status) => {
      if (status === "reconnecting" || status === "connecting") resyncAll();
      if (status === "down") for (const feed of this.feeds.values()) this.setStatus(feed, "unavailable");
    });
    this.offSocket = () => { offReconnected(); offStatus(); };
    this.startFeed("depth");
    if (this.rpi) this.startFeed("rpi");
    this.opts.onChange();
  }

  /** The RPI layer (setting «Показывать RPI»): its own stream and snapshot, only while on. */
  setRpi(on: boolean): void {
    if (on === this.rpi) return;
    this.rpi = on;
    if (!this.symbol) return;
    if (on) this.startFeed("rpi");
    else this.stopFeed("rpi");
    this.opts.onChange();
  }

  /** Drops the books and syncs them again from fresh snapshots (PRD §15: the tab was hidden). */
  rebuild(): void {
    for (const feed of this.feeds.values()) this.resync(feed);
  }

  close(): void {
    this.controller?.abort();
    this.controller = null;
    for (const kind of [...this.feeds.keys()]) this.stopFeed(kind);
    this.offSocket?.();
    this.offSocket = null;
    this.symbol = "";
  }

  private startFeed(kind: BinanceBookKind): void {
    if (this.feeds.has(kind)) return;
    const lower = this.symbol.toLowerCase();
    const feed = new Feed(kind, kind === "depth" ? `${lower}@depth@100ms` : `${lower}@rpiDepth@500ms`);
    this.feeds.set(kind, feed);
    feed.unsubscribe = this.opts.ws.subscribe(BINANCE_BOOK_ROUTE, [feed.stream], (message) => this.onMessage(feed, message));
    this.armResync(feed);
  }

  private stopFeed(kind: BinanceBookKind): void {
    const feed = this.feeds.get(kind);
    if (!feed) return;
    feed.unsubscribe?.();
    feed.clearTimers();
    this.feeds.delete(kind);
  }

  private onMessage(feed: Feed, message: unknown): void {
    if (this.feeds.get(feed.kind) !== feed) return;
    const event = parseBinanceDepthMessage(message, feed.stream);
    if (!event) return;
    const wasLive = feed.book.state() === "live";
    if (feed.book.onEvent(event) === "fetchSnapshot") {
      this.setStatus(feed, "resyncing");
      this.armResync(feed);
      this.requestSnapshot(feed, 0);
      return;
    }
    if (feed.book.state() === "live") {
      if (!wasLive) this.becameLive(feed);
      else this.checkEdges(feed);
      return;
    }
    const pending = feed.book.tryPending();
    if (pending === "live") this.becameLive(feed);
    else if (pending === "stale") this.retryStale(feed);
    // the first events are in the buffer: now a snapshot can be laid under them
    else if (pending === "none") this.requestSnapshot(feed, 0);
  }

  private becameLive(feed: Feed): void {
    if (feed.resyncTimer) clearTimeout(feed.resyncTimer);
    feed.resyncTimer = null;
    feed.staleDelayMs = CFG.snapshotRetryMs;
    this.setStatus(feed, "live");
  }

  /** A stale snapshot: ask again after a pause that grows with every stale answer in a row. */
  private retryStale(feed: Feed): void {
    const delay = feed.staleDelayMs;
    feed.staleDelayMs = Math.min(delay * 2, CFG.staleRetryMaxMs);
    this.requestSnapshot(feed, delay);
  }

  /**
   * The 1000 levels of a snapshot cover only a fraction of a percent for BTC and ETH (DECISIONS T21), and the levels
   * past them are left out of the strip. Once the best bid or ask has used up `edgeRoomFrac` of the room to its
   * coverage edge, the book starts over from a snapshot around the new price (at most every `edgeResyncSec`).
   */
  private checkEdges(feed: Feed): void {
    const now = Date.now();
    if (now - feed.edgeCheckedAt < CFG.edgeCheckMs) return;
    feed.edgeCheckedAt = now;
    if (now - feed.edgeResyncAt < CFG.edgeResyncSec * 1000) return;
    if (feed.book.edgeRoom() > CFG.edgeRoomFrac) return;
    feed.edgeResyncAt = now;
    this.resync(feed);
  }

  private resync(feed: Feed): void {
    feed.book.reset();
    // an answer to an older request would be laid under a book that has started over: ask afresh
    feed.cancelRequest();
    feed.staleDelayMs = CFG.snapshotRetryMs;
    if (feed.status === "live") this.setStatus(feed, "resyncing");
    this.armResync(feed);
  }

  /** One snapshot request at a time; one that does not make the book live within `resyncSec` is made again. */
  private requestSnapshot(feed: Feed, delayMs: number): void {
    if (feed.inFlight || feed.retryTimer) return;
    if (delayMs > 0) {
      feed.retryTimer = setTimeout(() => {
        feed.retryTimer = null;
        this.requestSnapshot(feed, 0);
      }, delayMs);
      return;
    }
    const controller = this.controller;
    if (!controller || this.feeds.get(feed.kind) !== feed) return;
    feed.inFlight = true;
    const own = new AbortController();
    feed.request = own;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), CFG.snapshotTimeoutSec * 1000);
    const signal = AbortSignal.any([controller.signal, own.signal, timeout.signal]);
    const current = () => !controller.signal.aborted && !own.signal.aborted && this.feeds.get(feed.kind) === feed;
    this.opts.fetchSnapshot(this.symbol, feed.kind, signal).finally(() => clearTimeout(timer)).then(
      (snapshot) => {
        if (!current()) return;
        feed.inFlight = false;
        feed.request = null;
        const fit = feed.book.onSnapshot(snapshot);
        if (fit === "live") this.becameLive(feed);
        else if (fit === "stale") this.retryStale(feed);
        this.opts.onChange();
      },
      () => {
        if (!current()) return;
        feed.inFlight = false;
        feed.request = null;
        if (timeout.signal.aborted) {
          this.requestSnapshot(feed, 0);
          return;
        }
        // refused (rate limit, Binance unreachable): «нет данных», asked again after `retrySec`
        this.setStatus(feed, "unavailable");
        this.requestSnapshot(feed, CFG.retrySec * 1000);
      },
    );
  }

  private armResync(feed: Feed): void {
    if (feed.resyncTimer) clearTimeout(feed.resyncTimer);
    feed.resyncTimer = setTimeout(() => {
      feed.resyncTimer = null;
      if (feed.book.state() === "live" || this.feeds.get(feed.kind) !== feed) return;
      // no snapshot fitted the stream in time: ask again, unless the socket is down anyway. With no event buffered a
      // snapshot could not be laid yet (a quiet stream): the first event asks for one itself
      if (this.opts.ws.getStatus(BINANCE_BOOK_ROUTE) === "open" && feed.book.hasBuffered()) this.requestSnapshot(feed, 0);
      this.armResync(feed);
    }, CFG.resyncSec * 1000);
  }

  private setStatus(feed: Feed, status: BookStatus): void {
    if (status === feed.status) return;
    feed.status = status;
    this.opts.onChange();
  }
}
