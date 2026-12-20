export interface LatencySummary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

/**
 * Rolling price latency (PRD §15: ≤ 1 s from the event time at home, ≤ 300 ms on a VPS `E` to the chart): the last `size` samples of
 * «our clock − E», in ms. The clock offset against the exchange is added when reading, so a sync that lands
 * later corrects the samples already taken.
 */
export class LatencyStats {
  private readonly samples: number[] = [];
  private next = 0;

  constructor(private readonly size = 1000) {}

  /** `localLagMs`: `Date.now() − E`, uncorrected. */
  add(localLagMs: number): void {
    if (!Number.isFinite(localLagMs)) return;
    if (this.samples.length < this.size) this.samples.push(localLagMs);
    else this.samples[this.next] = localLagMs;
    this.next = (this.next + 1) % this.size;
  }

  /** Percentiles in exchange time (`offsetMs`: exchange clock minus ours); null before the first sample. */
  summary(offsetMs = 0): LatencySummary | null {
    if (this.samples.length === 0) return null;
    const sorted = this.samples.map((x) => x + offsetMs).sort((a, b) => a - b);
    const at = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]);
    return { count: sorted.length, p50: at(0.5), p95: at(0.95), max: Math.round(sorted[sorted.length - 1]) };
  }

  clear(): void {
    this.samples.length = 0;
    this.next = 0;
  }
}
