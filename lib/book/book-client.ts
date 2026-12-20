import { FIXTURES_ENABLED } from "@/lib/fixtures/browser";
import { pageReplaySpeed } from "@/lib/fixtures/fixture-socket";
import { BYBIT_BROWSER_WS } from "@/lib/exchange/bybit/ws-endpoint";
import { BINANCE_WS } from "@/lib/exchange/binance/ws-endpoint";
import type { BookStatus, BookView } from "./book-engine";
import type { BookFrame, BookOptions } from "./order-book";
import type { BookSource } from "@/lib/types";
import { createBookHost, type BookReply, type BookRequest, type HeatmapRequest } from "./book-host";
import type { HeatmapFrame } from "./heatmap";

const STUCK_MS = 2000;

/**
 * The page's handle on the book worker: `open(symbol, options)`, then `frame(view)` at most every `redrawMs`; the latest
 * frame and status come back through `onFrame` / `onStatus`. A request made while the previous one is unanswered
 * is skipped, so a busy worker never queues stale views.
 */
export class BookClient {
  private readonly send: (request: BookRequest) => void;
  private readonly terminate: () => void;
  private nextId = 1;
  private waiting = 0;
  private waitingSince = 0;
  private heatWaiting = 0;
  private heatWaitingSince = 0;
  private frameListener: (frame: BookFrame) => void = () => {};
  private heatmapListener: (frame: HeatmapFrame) => void = () => {};
  private statusListener: (symbol: string, status: BookStatus, source: BookSource) => void = () => {};

  constructor() {
    const receive = (reply: BookReply) => {
      if (reply.type === "status") this.statusListener(reply.symbol, reply.status, reply.source);
      else if (reply.type === "heatmap") {
        if (reply.id !== this.heatWaiting) return;
        this.heatWaiting = 0;
        this.heatmapListener(reply.frame);
      } else if (reply.id === this.waiting) {
        this.waiting = 0;
        this.frameListener(reply.frame);
      }
    };
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL("./book.worker.ts", import.meta.url), { type: "module", name: "order-book" });
    } catch {
      worker = null;
    }
    if (worker) {
      const w = worker;
      w.onmessage = (ev: MessageEvent<BookReply>) => receive(ev.data);
      this.send = (request) => w.postMessage(request);
      this.terminate = () => w.terminate();
    } else {
      // no Worker (tests, an old browser): the same host on the page
      const host = createBookHost((reply) => setTimeout(() => receive(reply), 0));
      this.send = host;
      this.terminate = () => host({ type: "close" });
    }
    this.send({
      type: "init", bybitWsBase: BYBIT_BROWSER_WS, binanceWsBase: BINANCE_WS, fixtures: FIXTURES_ENABLED,
      speed: FIXTURES_ENABLED ? pageReplaySpeed() : 1, origin: window.location.origin,
    });
  }

  onFrame(fn: (frame: BookFrame) => void): void {
    this.frameListener = fn;
  }

  onHeatmap(fn: (frame: HeatmapFrame) => void): void {
    // a reply to a request made for the previous listener (another timeframe) must not hold off the next request
    this.heatWaiting = 0;
    this.heatmapListener = fn;
  }

  onStatus(fn: (symbol: string, status: BookStatus, source: BookSource) => void): void {
    this.statusListener = fn;
  }

  open(symbol: string, options: BookOptions): void {
    this.waiting = 0;
    this.heatWaiting = 0;
    this.send({ type: "open", symbol, options });
  }

  /** Book Source and RPI layer changed (the symbol stays). */
  configure(options: BookOptions): void {
    this.waiting = 0;
    this.send({ type: "configure", options });
  }

  /** Every open book is rebuilt from a fresh snapshot (PRD §15: the tab is visible again). */
  rebuild(): void {
    this.send({ type: "rebuild" });
  }

  close(): void {
    this.waiting = 0;
    this.heatWaiting = 0;
    this.send({ type: "close" });
  }

  /** Asks for the bins of `view`; false when the previous request is still out. */
  frame(view: BookView): boolean {
    // a reply lost to a restarted worker must not stop the strip for good
    if (this.waiting && Date.now() - this.waitingSince < STUCK_MS) return false;
    this.waiting = this.nextId++;
    this.waitingSince = Date.now();
    this.send({ type: "frame", id: this.waiting, view });
    return true;
  }

  /** The chart symbol's tickSize, once known: the heatmap's step is whole ticks of it (PRD §6). */
  setTickSize(symbol: string, tickSize: string): void {
    this.send({ type: "tickSize", symbol, tickSize });
  }

  /** Asks for the heatmap's candles (PRD §6); false when the previous request is still out. */
  heatmap(request: HeatmapRequest): boolean {
    if (this.heatWaiting && Date.now() - this.heatWaitingSince < STUCK_MS) return false;
    this.heatWaiting = this.nextId++;
    this.heatWaitingSince = Date.now();
    this.send({ type: "heatmap", id: this.heatWaiting, request });
    return true;
  }

  dispose(): void {
    this.terminate();
  }
}
