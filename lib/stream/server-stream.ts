"use client";

import { AssetStore } from "@/lib/assets/asset-store";
import { diffEvent, signalEvent, snapshotEvent, tickersEvent } from "@/lib/screener/events";
import { ratingEvent } from "@/lib/rating/events";
import { RatingStore } from "@/lib/rating/rating-store";
import { SignalStore } from "@/lib/signals/signal-store";

/**
 * The page's one connection to `/api/stream` (PRD §10.5), shared by the asset list, the
 * «Рекомендуемые» button and the panel: one EventSource however many components read it. Opened by
 * the first `retain`, closed when the last one releases. EventSource reconnects on its own; each
 * reconnect brings a fresh `snapshot`.
 */
export class ServerStream {
  readonly assets = new AssetStore();
  readonly signals = new SignalStore();
  readonly ratings = new RatingStore();
  private source: EventSource | null = null;
  private users = 0;

  constructor(private readonly url = "/api/stream") {}

  /** Returns the release function. */
  retain(): () => void {
    this.users++;
    if (this.users === 1) this.open();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.users--;
      if (this.users === 0) this.close();
    };
  }

  private open(): void {
    if (typeof EventSource === "undefined") return; // server render, or a test environment without it
    const source = new EventSource(this.url);
    this.source = source;
    const on = <T>(name: string, parse: (raw: unknown) => T, apply: (event: T) => void) =>
      source.addEventListener(name, (message: MessageEvent) => {
        try {
          apply(parse(JSON.parse(String(message.data))));
        } catch (error) {
          console.warn(`stream: invalid ${name} event skipped:`, error);
        }
      });
    on("snapshot", (raw) => snapshotEvent.parse(raw), (e) => {
      this.assets.applySnapshot(e);
      this.signals.applySnapshot(e);
      this.ratings.apply(e.rating);
    });
    on("tickers", (raw) => tickersEvent.parse(raw), (e) => this.assets.applyTickers(e));
    on("diff", (raw) => diffEvent.parse(raw), (e) => this.signals.applyDiff(e));
    on("rating", (raw) => ratingEvent.parse(raw), (e) => this.ratings.apply(e));
    on("signal", (raw) => signalEvent.parse(raw), (e) => this.signals.applySignal(e));
    source.onopen = () => this.assets.setConnected(true);
    source.onerror = () => this.assets.setConnected(false);
  }

  private close(): void {
    this.source?.close();
    this.source = null;
    this.assets.setConnected(false);
  }
}

let shared: ServerStream | null = null;

/** The page-wide stream (created on first use, in the browser only). */
export function serverStream(): ServerStream {
  return (shared ??= new ServerStream());
}
