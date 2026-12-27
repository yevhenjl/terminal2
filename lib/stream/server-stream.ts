"use client";

import { AlertBoard } from "@/lib/alerts/board";
import { alertFiring, alertsEvent } from "@/lib/alerts/events";
import { AssetStore } from "@/lib/assets/asset-store";
import { diffEvent, signalEvent, snapshotEvent, tickersEvent } from "@/lib/screener/events";
import { ratingEvent } from "@/lib/rating/events";
import { inPlayEvent, type InPlayEvent } from "@/lib/in-play/events";
import { wakingEvent, type WakingEvent } from "@/lib/waking/events";
import { liquidationsEvent } from "@/lib/liquidations/events";
import { hintEvent } from "@/lib/hints/events";
import { HintHub } from "@/lib/hints/hub";
import { LiquidationHub } from "@/lib/liquidations/hub";
import { reversalEvent } from "@/lib/reversal/events";
import { RatingStore } from "@/lib/rating/rating-store";
import { SignalStore } from "@/lib/signals/signal-store";
import { LatestStore } from "./latest-store";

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
  readonly inPlay = new LatestStore<InPlayEvent>();
  readonly waking = new LatestStore<WakingEvent>();
  readonly liquidations = new LiquidationHub();
  readonly hints = new HintHub();
  readonly alerts = new AlertBoard();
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
      this.inPlay.apply(e.inPlay);
      this.waking.apply(e.waking);
      this.liquidations.connected();
      this.alerts.connected(e.alerts, e.firings);
    });
    on("tickers", (raw) => tickersEvent.parse(raw), (e) => this.assets.applyTickers(e));
    on("diff", (raw) => diffEvent.parse(raw), (e) => this.signals.applyDiff(e));
    on("rating", (raw) => ratingEvent.parse(raw), (e) => this.ratings.apply(e));
    on("inPlay", (raw) => inPlayEvent.parse(raw), (e) => this.inPlay.apply(e));
    on("waking", (raw) => wakingEvent.parse(raw), (e) => this.waking.apply(e));
    on("reversal", (raw) => reversalEvent.parse(raw), (e) => this.signals.applyReversals(e));
    on("liquidations", (raw) => liquidationsEvent.parse(raw), (e) => this.liquidations.push(e.rows));
    on("hint", (raw) => hintEvent.parse(raw), (e) => this.hints.push(e.hints, e.ended));
    on("alerts", (raw) => alertsEvent.parse(raw), (e) => this.alerts.set(e.alerts));
    on("alert", (raw) => alertFiring.parse(raw), (e) => this.alerts.fired(e));
    on("signal", (raw) => signalEvent.parse(raw), (e) => this.signals.applySignal(e));
    source.onopen = () => this.assets.setConnected(true);
    source.onerror = () => {
      this.assets.setConnected(false);
      this.liquidations.disconnected();
      this.hints.disconnected();
    };
  }

  private close(): void {
    this.source?.close();
    this.source = null;
    this.assets.setConnected(false);
    this.liquidations.disconnected();
  }
}

let shared: ServerStream | null = null;

/** The page-wide stream (created on first use, in the browser only). */
export function serverStream(): ServerStream {
  return (shared ??= new ServerStream());
}
