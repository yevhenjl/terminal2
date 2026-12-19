import type { TickerRow, TickersEvent } from "@/lib/screener/events";

/**
 * The browser's copy of the asset list: rows from the server's `snapshot` and `tickers` events.
 * Shaped for `useSyncExternalStore`: `getRows` keeps its identity until a change, so React skips renders in between.
 */
export class AssetStore {
  private readonly rows = new Map<string, TickerRow>();
  private cache: TickerRow[] | null = [];
  private connected = false;
  private streamed = false;
  private readonly listeners = new Set<() => void>();

  /** Arrow functions: passed to `useSyncExternalStore` as bare references. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getRows = (): TickerRow[] => (this.cache ??= [...this.rows.values()]);

  getConnected = (): boolean => this.connected;

  setConnected(connected: boolean): void {
    if (this.connected === connected) return;
    this.connected = connected;
    this.emit();
  }

  /** The server's whole state: replaces everything, so delisted symbols go. */
  applySnapshot(event: TickersEvent): void {
    // A server that has not loaded its symbol list yet sends an empty snapshot: keep what we have
    if (event.tickers.length === 0) return;
    this.streamed = true;
    this.rows.clear();
    for (const row of event.tickers) this.rows.set(row.symbol, row);
    this.changed();
  }

  /** The rows that changed in the last second. */
  applyTickers(event: TickersEvent): void {
    if (event.tickers.length === 0) return; // heartbeat
    for (const row of event.tickers) this.rows.set(row.symbol, row);
    this.changed();
  }

  /** `/api/symbols` numbers: fill gaps until the stream's first snapshot, which always wins. */
  seed(tickers: readonly TickerRow[]): void {
    if (this.streamed) return; // the snapshot is the truth about which symbols exist
    let added = false;
    for (const row of tickers) {
      if (this.rows.has(row.symbol)) continue;
      this.rows.set(row.symbol, row);
      added = true;
    }
    if (added) this.changed();
  }

  private changed(): void {
    this.cache = null;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
