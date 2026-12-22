import type { PriceAlert } from "@/lib/types";
import { readAlertsSeen, writeAlertsSeen } from "@/lib/view-state";
import type { AlertFiring } from "./events";

// Ids of the firings already told; more than a day of a few busy alerts
const TOLD_MAX = 1000;

/** The page's Price Alerts: the active ones of every symbol, and each firing once, whoever saw it first. */
export class AlertBoard {
  private list: readonly PriceAlert[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly firedListeners = new Set<(firings: readonly AlertFiring[]) => void>();
  private readonly told = new Set<string>();
  /** Exchange time of the last firing the server told this browser of, over reloads; null = not read yet. */
  private seenTs: number | null = null;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Oldest first; replaced as a whole on every change (for `useSyncExternalStore`). */
  get = (): readonly PriceAlert[] => this.list;

  /** New firings, oldest first; several at once when the page was away. */
  onFired(listener: (firings: readonly AlertFiring[]) => void): () => void {
    this.firedListeners.add(listener);
    return () => this.firedListeners.delete(listener);
  }

  set(alerts: readonly PriceAlert[]): void {
    this.list = alerts.filter((a) => a.active);
    for (const listener of [...this.listeners]) listener();
  }

  /** A new or changed alert; one that is over leaves the board. */
  put(alert: PriceAlert): void {
    const known = this.list.some((a) => a.id === alert.id);
    this.set(known ? this.list.map((a) => (a.id === alert.id ? alert : a)) : [...this.list, alert]);
  }

  remove(id: string): void {
    this.set(this.list.filter((a) => a.id !== id));
  }

  /** The state at a (re)connection. `firings`: of the last hours; the ones this browser has not heard of are told now. */
  connected(alerts: readonly PriceAlert[], firings: readonly AlertFiring[]): void {
    this.set(alerts);
    this.seenTs ??= readAlertsSeen();
    const missed = firings.filter((f) => f.ts > this.seenTs!);
    this.tell(missed);
    this.markSeen(missed);
  }

  /** The `alert` event. */
  fired(firing: AlertFiring): void {
    this.apply(firing);
    this.tell([firing]);
    this.markSeen([firing]);
  }

  /** The page saw the crossing itself. The server's own word of it is still to come, so nothing is marked as seen. */
  firedHere(firings: readonly AlertFiring[]): void {
    for (const firing of firings) this.apply(firing);
    this.tell(firings);
  }

  private apply({ alert }: AlertFiring): void {
    if (this.list.some((a) => a.id === alert.id)) this.put(alert);
  }

  private tell(firings: readonly AlertFiring[]): void {
    const news = firings.filter((f) => !this.told.has(f.id));
    if (news.length === 0) return;
    for (const { id } of news) this.told.add(id);
    while (this.told.size > TOLD_MAX) this.told.delete(this.told.values().next().value!);
    for (const listener of this.firedListeners) listener(news);
  }

  private markSeen(firings: readonly AlertFiring[]): void {
    const newest = Math.max(this.seenTs ?? readAlertsSeen(), ...firings.map((f) => f.ts));
    if (newest === this.seenTs) return;
    this.seenTs = newest;
    writeAlertsSeen(newest);
  }
}
