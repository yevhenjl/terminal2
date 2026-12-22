import type { SymbolLiquidationMinute } from "./events";

export interface LiquidationListener {
  /** The stream (re)connected: rows sent while it was down are missing here, the stored ones have to be read again. */
  onConnected: () => void;
  onRows: (rows: readonly SymbolLiquidationMinute[]) => void;
}

/** The page's `liquidations` events from `/api/stream`, passed on to the feed of each chart. */
export class LiquidationHub {
  private live = false;
  private readonly listeners = new Set<LiquidationListener>();

  get isConnected(): boolean {
    return this.live;
  }

  subscribe(listener: LiquidationListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  connected(): void {
    this.live = true;
    for (const l of this.listeners) l.onConnected();
  }

  disconnected(): void {
    this.live = false;
  }

  push(rows: readonly SymbolLiquidationMinute[]): void {
    for (const l of this.listeners) l.onRows(rows);
  }
}
