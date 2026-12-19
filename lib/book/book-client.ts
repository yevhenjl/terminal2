import { FIXTURES_ENABLED } from "@/lib/fixtures/browser";
import { pageReplaySpeed } from "@/lib/fixtures/fixture-socket";
import { BYBIT_BROWSER_WS } from "@/lib/exchange/bybit/ws-endpoint";
import type { BookFrame, BookStatus, BookView } from "./book-engine";
import { createBookHost, type BookReply, type BookRequest } from "./book-host";

const STUCK_MS = 2000;

/**
 * The page's handle on the book worker: `open(symbol)`, then `frame(view)` at most every `redrawMs`; the latest
 * frame and status come back through `onFrame` / `onStatus`. A request made while the previous one is unanswered
 * is skipped, so a busy worker never queues stale views.
 */
export class BookClient {
  private readonly send: (request: BookRequest) => void;
  private readonly terminate: () => void;
  private nextId = 1;
  private waiting = 0;
  private waitingSince = 0;
  private frameListener: (frame: BookFrame) => void = () => {};
  private statusListener: (symbol: string, status: BookStatus) => void = () => {};

  constructor() {
    const receive = (reply: BookReply) => {
      if (reply.type === "status") this.statusListener(reply.symbol, reply.status);
      else if (reply.id === this.waiting) {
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
      type: "init", wsBase: BYBIT_BROWSER_WS, fixtures: FIXTURES_ENABLED,
      speed: FIXTURES_ENABLED ? pageReplaySpeed() : 1, origin: window.location.origin,
    });
  }

  onFrame(fn: (frame: BookFrame) => void): void {
    this.frameListener = fn;
  }

  onStatus(fn: (symbol: string, status: BookStatus) => void): void {
    this.statusListener = fn;
  }

  open(symbol: string): void {
    this.waiting = 0;
    this.send({ type: "open", symbol });
  }

  close(): void {
    this.waiting = 0;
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

  dispose(): void {
    this.terminate();
  }
}
