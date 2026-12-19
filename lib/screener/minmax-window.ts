/**
 * Minimum and maximum of the per-second prices of the last `windowSec` seconds in O(1) amortised per
 * second (PRD §10.2): two monotonic deques. The min deque keeps prices rising from head to tail, the
 * max deque falling; a sample leaves the head once it is older than the window. The window is
 * inclusive on both ends: at second t it holds t − windowSec … t.
 */
export class MinMaxWindow {
  private readonly minQ = new Deque();
  private readonly maxQ = new Deque();
  private newest = -Infinity;

  constructor(private readonly windowSec: number) {}

  /** Adds the price of second `sec` (seconds must not go back; a repeat of the newest second replaces it). */
  push(sec: number, price: number): void {
    if (sec < this.newest) return;
    if (sec === this.newest) {
      // the same second again: the newer price wins (rare: a timer that fired twice within a second)
      this.minQ.popBackIf((s) => s === sec);
      this.maxQ.popBackIf((s) => s === sec);
    }
    this.newest = sec;
    while (!this.minQ.empty() && this.minQ.backPrice() >= price) this.minQ.popBack();
    this.minQ.pushBack(sec, price);
    while (!this.maxQ.empty() && this.maxQ.backPrice() <= price) this.maxQ.popBack();
    this.maxQ.pushBack(sec, price);
    const oldest = sec - this.windowSec;
    while (this.minQ.frontSec() < oldest) this.minQ.popFront();
    while (this.maxQ.frontSec() < oldest) this.maxQ.popFront();
  }

  /** Forgets everything; the next `push` starts a fresh window. */
  clear(): void {
    this.minQ.clear();
    this.maxQ.clear();
    this.newest = -Infinity;
  }

  /** The lowest price in the window and its second (the latest one on ties), or null when empty. */
  min(): { sec: number; price: number } | null {
    return this.minQ.empty() ? null : { sec: this.minQ.frontSec(), price: this.minQ.frontPrice() };
  }

  /** The highest price in the window and its second (the latest one on ties), or null when empty. */
  max(): { sec: number; price: number } | null {
    return this.maxQ.empty() ? null : { sec: this.maxQ.frontSec(), price: this.maxQ.frontPrice() };
  }
}

/** A growable array deque of (second, price) pairs; the head index moves instead of shifting. */
class Deque {
  private secs: number[] = [];
  private prices: number[] = [];
  private head = 0;

  empty(): boolean {
    return this.head >= this.secs.length;
  }

  pushBack(sec: number, price: number): void {
    this.secs.push(sec);
    this.prices.push(price);
  }

  popBack(): void {
    this.secs.pop();
    this.prices.pop();
  }

  popBackIf(match: (sec: number) => boolean): void {
    if (!this.empty() && match(this.secs[this.secs.length - 1])) this.popBack();
  }

  popFront(): void {
    this.head++;
    // compact once the dead head is the larger half, so memory stays bounded by the window
    if (this.head > 64 && this.head * 2 > this.secs.length) {
      this.secs = this.secs.slice(this.head);
      this.prices = this.prices.slice(this.head);
      this.head = 0;
    }
  }

  frontSec(): number {
    return this.empty() ? Infinity : this.secs[this.head];
  }

  frontPrice(): number {
    return this.prices[this.head];
  }

  backPrice(): number {
    return this.prices[this.prices.length - 1];
  }

  clear(): void {
    this.secs = [];
    this.prices = [];
    this.head = 0;
  }
}
