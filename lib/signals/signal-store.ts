import type { DiffEvent, ImpulseRow, SignalEvent } from "@/lib/screener/events";

/**
 * The browser's copy of the Signal rows («Рекомендуемые», PRD §10.4–10.5): the `snapshot` sets them,
 * `diff` changes them, `signal` bumps a counter that the button's pulse keys on.
 * Shaped for `useSyncExternalStore`, like `AssetStore`.
 */
export class SignalStore {
  private readonly impulses = new Map<string, ImpulseRow>();
  private cache: ImpulseRow[] | null = [];
  private pulse = 0;
  private lastSignal: SignalEvent["signal"] | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getImpulses = (): ImpulseRow[] => (this.cache ??= [...this.impulses.values()]);

  /** Grows by one with every new Signal; the button restarts its pulse animation on a change. */
  getPulse = (): number => this.pulse;

  getLastSignal = (): SignalEvent["signal"] | null => this.lastSignal;

  applySnapshot(impulses: readonly ImpulseRow[]): void {
    this.impulses.clear();
    for (const row of impulses) if (row.state !== "expired") this.impulses.set(row.symbol, row);
    this.changed();
  }

  applyDiff(event: DiffEvent): void {
    for (const symbol of event.removed) this.impulses.delete(symbol);
    for (const row of event.impulses) {
      if (row.state === "expired") this.impulses.delete(row.symbol);
      else this.impulses.set(row.symbol, row);
    }
    this.changed();
  }

  applySignal(event: SignalEvent): void {
    this.pulse++;
    this.lastSignal = event.signal;
    this.emit();
  }

  private changed(): void {
    this.cache = null;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

/** Active Impulse rows: what the counter on the «Рекомендуемые» button shows (PRD §9). */
export function activeCount(rows: readonly ImpulseRow[]): number {
  return rows.filter((r) => r.state === "active").length;
}

/**
 * The «Импульс ≥5%/5m» tab order (PRD §10.2): signal time, newest first, then the larger |M₅|;
 * the symbol last, so the order is stable.
 */
export function sortImpulses(rows: readonly ImpulseRow[]): ImpulseRow[] {
  return [...rows].sort((a, b) => b.since - a.since || Math.abs(b.m5Pct) - Math.abs(a.m5Pct) || a.symbol.localeCompare(b.symbol));
}

/** Whole minutes since the signal, for «сигнал X мин назад». */
export function minutesAgo(since: number, now: number): number {
  return Math.max(0, Math.floor((now - since) / 60_000));
}
