/**
 * Rolling median of each symbol's spread (PRD §2, §10.6): `!bookTicker` sends a symbol about every 5 s, the rating
 * reads the median of the samples of the last `windowMs`. Older samples are dropped as new ones arrive and on read.
 */
export class SpreadMedian {
  private readonly samples = new Map<string, { t: number; bps: number }[]>();

  constructor(private readonly windowMs: number) {}

  add(symbol: string, t: number, bps: number): void {
    if (!Number.isFinite(bps) || bps < 0) return;
    let list = this.samples.get(symbol);
    if (!list) this.samples.set(symbol, (list = []));
    list.push({ t, bps });
    this.prune(list, t);
  }

  /** Samples kept of a symbol. */
  count(symbol: string): number {
    return this.samples.get(symbol)?.length ?? 0;
  }

  /** Drops what has left the window, of every symbol. */
  pruneAll(now: number): void {
    for (const [symbol, list] of this.samples) {
      this.prune(list, now);
      if (list.length === 0) this.samples.delete(symbol);
    }
  }

  /** The median spread in bps over the window ending at `now`; null without a sample in it. */
  median(symbol: string, now: number): number | null {
    const list = this.samples.get(symbol);
    if (!list) return null;
    this.prune(list, now);
    if (list.length === 0) {
      this.samples.delete(symbol);
      return null;
    }
    const sorted = list.map((s) => s.bps).sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  private prune(list: { t: number }[], now: number): void {
    let drop = 0;
    while (drop < list.length && list[drop].t <= now - this.windowMs) drop++;
    if (drop > 0) list.splice(0, drop);
  }
}
