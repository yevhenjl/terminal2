/**
 * Per-second price history of one symbol in a fixed ring (PRD §3: 360 points, enough for the 5m
 * change plus a minute of slack). The slot of second `t` is `t % capacity`; its stamp says which
 * second the price belongs to, so a stale slot is never mistaken for a fresh one.
 */
export class PriceRing {
  private readonly prices: Float64Array;
  private readonly stamps: Float64Array;
  private newest = -Infinity;

  constructor(private readonly capacity: number) {
    this.prices = new Float64Array(capacity);
    this.stamps = new Float64Array(capacity).fill(-1);
  }

  /** Records the price of second `sec` (seconds must not go back). */
  push(sec: number, price: number): void {
    if (sec < this.newest) return; // the clock went back; the ring only grows forward
    const slot = sec % this.capacity;
    this.prices[slot] = price;
    this.stamps[slot] = sec;
    if (sec > this.newest) this.newest = sec;
  }

  /**
   * Fills a second from older data (the cold start's 1m klines): a second newer than the ring's newest
   * is a plain `push`; an older one inside the ring is written only where no price of that second was
   * recorded, so live prices always win.
   */
  backfill(sec: number, price: number): void {
    if (sec > this.newest) return this.push(sec, price);
    if (sec <= this.newest - this.capacity) return;
    const slot = sec % this.capacity;
    if (this.stamps[slot] === sec) return;
    this.prices[slot] = price;
    this.stamps[slot] = sec;
  }

  /** The price in force at second `sec`: the latest one recorded at or before it, within the ring. */
  priceAt(sec: number): number | null {
    if (this.newest === -Infinity) return null; // nothing recorded yet
    const oldest = this.newest - this.capacity + 1;
    for (let t = Math.min(sec, this.newest); t >= oldest; t--) {
      const slot = t % this.capacity;
      if (this.stamps[slot] === t) return this.prices[slot];
    }
    return null;
  }

  /** Percent change of the price at `nowSec` against `windowSec` earlier; null without that much history. */
  changePct(nowSec: number, windowSec: number): number | null {
    const now = this.priceAt(nowSec);
    const before = this.priceAt(nowSec - windowSec);
    if (now === null || before === null || before === 0) return null;
    return (now / before - 1) * 100;
  }
}
