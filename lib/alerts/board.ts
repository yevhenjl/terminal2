import { DEFAULTS } from "@/config/defaults";
import type { PriceAlert } from "@/lib/types";
import { readAlertsSeen, writeAlertsSeen, type AlertsSeen } from "@/lib/view-state";
import type { AlertChange, AlertFiring } from "./events";

// Ids of the firings already told; more than a day of a few busy alerts
const TOLD_MAX = 1000;
const REPEAT_MS = DEFAULTS.alerts.repeatMin * 60_000;

/** A change on its way to the server; `null` deletes the alert. */
interface Edit { id: string; change: AlertChange | null }

/**
 * The page's Price Alerts: the active ones of every symbol, and each firing once, whoever saw it first. What is shown is
 * what the server has said, with the trader's changes that it has not answered yet on top.
 */
export class AlertBoard {
  private server: readonly PriceAlert[] = [];
  private edits: readonly Edit[] = [];
  private shown: readonly PriceAlert[] = [];
  /** Ids the server has named: a late answer to `create` must not bring back an alert that is over by now. */
  private readonly known = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly firedListeners = new Set<(firings: readonly AlertFiring[]) => void>();
  /** When each firing was told, exchange time, by its id. */
  private readonly told = new Map<string, number>();
  /** The last firing the server told this browser of, over reloads; null = not read yet. */
  private seen: AlertsSeen | null = null;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Oldest first; replaced as a whole on every change (for `useSyncExternalStore`). */
  get = (): readonly PriceAlert[] => this.shown;

  /** New firings, oldest first; several at once when the page was away. */
  onFired(listener: (firings: readonly AlertFiring[]) => void): () => void {
    this.firedListeners.add(listener);
    return () => this.firedListeners.delete(listener);
  }

  /** The server's whole list. */
  set(alerts: readonly PriceAlert[]): void {
    for (const { id } of alerts) this.known.add(id);
    this.server = alerts.filter((a) => a.active);
    this.refresh();
  }

  /** The server's answer to a new alert. */
  created(alert: PriceAlert): void {
    if (!this.known.has(alert.id)) this.set([...this.server, alert]);
  }

  /** The alert is gone on the server. */
  gone(id: string): void {
    this.set(this.server.filter((a) => a.id !== id));
  }

  /** Shows a change at once. The returned function ends it, when the server has answered: saved, or not and taken back. */
  edit(id: string, change: AlertChange | null): (saved: boolean) => void {
    const edit: Edit = { id, change };
    this.edits = [...this.edits, edit];
    this.refresh();
    return (saved) => {
      this.edits = this.edits.filter((e) => e !== edit);
      if (saved) this.server = applied(this.server, edit);
      this.refresh();
    };
  }

  /** The state at a (re)connection. `firings`: of the last hours; the ones this browser has not heard of are told now. */
  connected(alerts: readonly PriceAlert[], firings: readonly AlertFiring[]): void {
    this.set(alerts);
    const { ts, ids } = (this.seen ??= readAlertsSeen());
    const missed = firings.filter((f) => f.ts > ts || (f.ts === ts && !ids.includes(f.id)));
    this.tell(missed);
    this.markSeen(missed);
  }

  /** The `alert` event. */
  fired(firing: AlertFiring): void {
    this.known.add(firing.alert.id);
    this.set(this.server.map((a) => (a.id === firing.alert.id ? firing.alert : a)));
    this.tell([firing]);
    this.markSeen([firing]);
  }

  /** The page saw the crossing itself. The server's own word of it is still to come, so nothing is marked as seen. */
  firedHere(firings: readonly AlertFiring[]): void {
    const fired = new Map(firings.map((f) => [f.alert.id, f.alert]));
    this.set(this.server.map((a) => {
      const now = fired.get(a.id);
      // only this much: the rest of it may be a change the server has not taken yet
      return now ? { ...a, firedTs: now.firedTs, active: now.active } : a;
    }));
    this.tell(firings);
  }

  private refresh(): void {
    this.shown = this.edits.reduce(applied, this.server);
    for (const listener of [...this.listeners]) listener();
  }

  private tell(firings: readonly AlertFiring[]): void {
    const news = firings.flatMap((f) => {
      const at = this.told.get(f.id);
      if (at !== undefined && f.ts - at < REPEAT_MS) return [];
      this.told.set(f.id, f.ts);
      // the server never heard of the earlier one (its report was lost), so it gave the next one the same id
      return [at === undefined ? f : { ...f, id: `${f.id}:${f.ts}` }];
    });
    if (news.length === 0) return;
    while (this.told.size > TOLD_MAX) this.told.delete(this.told.keys().next().value!);
    for (const listener of this.firedListeners) listener(news);
  }

  private markSeen(firings: readonly AlertFiring[]): void {
    if (firings.length === 0) return;
    const before = (this.seen ??= readAlertsSeen());
    const ts = Math.max(before.ts, ...firings.map((f) => f.ts));
    const ids = firings.filter((f) => f.ts === ts).map((f) => f.id);
    this.seen = { ts, ids: ts === before.ts ? [...new Set([...before.ids, ...ids])] : ids };
    writeAlertsSeen(this.seen);
  }
}

function applied(alerts: readonly PriceAlert[], { id, change }: Edit): readonly PriceAlert[] {
  return change === null ? alerts.filter((a) => a.id !== id) : alerts.map((a) => (a.id === id ? { ...a, ...change } : a));
}
