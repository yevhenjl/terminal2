import { DEFAULTS } from "@/config/defaults";
import { liquidationsResponse, type LiquidationMinute } from "./events";
import type { LiquidationHub } from "./hub";

export async function fetchLiquidations(symbol: string, signal: AbortSignal): Promise<LiquidationMinute[]> {
  const res = await fetch(`/api/liquidations?${new URLSearchParams({ symbol })}`, { signal });
  if (!res.ok) throw new Error(`liquidations request failed: ${res.status}`);
  return liquidationsResponse.parse(await res.json()).minutes;
}

export interface LiquidationFeedOptions {
  symbol: string;
  hub: Pick<LiquidationHub, "isConnected" | "subscribe">;
  fetchHistory?: (symbol: string, signal: AbortSignal) => Promise<LiquidationMinute[]>;
  onChange: () => void;
}

/**
 * Liquidations of one chart's symbol: the stored minutes, read once the stream is up (and again after each reconnect),
 * plus the live rows. A minute's total only grows, so of two rows of a minute the one with more orders is the newer,
 * whichever came first.
 */
export class LiquidationFeed {
  private readonly byKey = new Map<string, LiquidationMinute>();
  private revision = 0;
  private request: AbortController | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private off: (() => void) | null = null;

  constructor(private readonly opts: LiquidationFeedOptions) {}

  start(): void {
    this.off?.();
    this.off = this.opts.hub.subscribe({
      onConnected: () => void this.load(),
      onRows: (rows) => this.merge(rows.filter((r) => r.symbol === this.opts.symbol)),
    });
    if (this.opts.hub.isConnected) void this.load();
  }

  stop(): void {
    this.off?.();
    this.off = null;
    this.cancel();
  }

  /** Every known minute, in no particular order. */
  minutes(): Iterable<LiquidationMinute> {
    return this.byKey.values();
  }

  /** Changes whenever `minutes` does. */
  version(): number {
    return this.revision;
  }

  private cancel(): void {
    this.request?.abort();
    this.request = null;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  private async load(): Promise<void> {
    this.cancel();
    const request = new AbortController();
    this.request = request;
    try {
      const minutes = await (this.opts.fetchHistory ?? fetchLiquidations)(this.opts.symbol, request.signal);
      if (!request.signal.aborted) this.merge(minutes);
    } catch (error) {
      if (request.signal.aborted) return;
      console.warn(`liquidations of ${this.opts.symbol} unavailable, retrying:`, error);
      this.retry = setTimeout(() => void this.load(), DEFAULTS.liq.historyRetrySec * 1000);
    }
  }

  private merge(rows: readonly LiquidationMinute[]): void {
    let changed = false;
    for (const row of rows) {
      const key = `${row.t}:${row.side}`;
      const known = this.byKey.get(key);
      if (known && known.count >= row.count) continue;
      this.byKey.set(key, row);
      changed = true;
    }
    if (!changed) return;
    this.revision++;
    this.opts.onChange();
  }
}
