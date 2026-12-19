import { DEFAULTS } from "@/config/defaults";
import type { Candle, TF } from "@/lib/types";

export interface SeriesCacheOptions {
  ttlMs?: number;
  now?: () => number;
}

/**
 * Candles of the timeframes the trader left, per symbol, for `chart.tfCacheSec` seconds (PRD §5):
 * switching back renders them at once while fresh data loads in the background.
 */
export class SeriesCache {
  private readonly entries = new Map<string, { at: number; candles: Candle[] }>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(opts: SeriesCacheOptions = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULTS.chart.tfCacheSec * 1000;
    this.now = opts.now ?? Date.now;
  }

  put(symbol: string, tf: TF, candles: Candle[]): void {
    this.prune();
    if (candles.length === 0) return;
    this.entries.set(key(symbol, tf), { at: this.now(), candles });
  }

  get(symbol: string, tf: TF): Candle[] | null {
    const entry = this.entries.get(key(symbol, tf));
    if (!entry) return null;
    if (this.now() - entry.at > this.ttlMs) {
      this.entries.delete(key(symbol, tf));
      return null;
    }
    return entry.candles;
  }

  size(): number {
    return this.entries.size;
  }

  private prune(): void {
    const now = this.now();
    for (const [k, entry] of this.entries) if (now - entry.at > this.ttlMs) this.entries.delete(k);
  }
}

const key = (symbol: string, tf: TF) => `${symbol}|${tf}`;
