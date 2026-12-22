export interface StickyOptions<T> {
  /** It has a button beside it that the pointer must be able to reach. */
  sticky: (value: T) => boolean;
  /** Both are the same thing on the chart. */
  same: (a: T, b: T) => boolean;
  /** The pointer has to rest on a sticky thing this long before it shows. */
  dwellMs: number;
  /** A sticky thing stays this long after the pointer has left it. */
  graceMs: number;
}

/**
 * What the pointer is on, for a popover over the chart. A sticky value stays where it came up, and outlives the pointer
 * by `graceMs`: long enough to cross to the popover, which then keeps it with `hold`. Its own little store, so that
 * pointer moves re-render only the popover, never the whole chart component.
 */
export class StickyHover<T extends object> {
  private shown: T | null = null;
  private under: T | null = null;
  private held = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: StickyOptions<T>) {}

  get = (): T | null => this.shown;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The pointer moved on the chart: this is under it now. */
  over(value: T | null): void {
    const { sticky, same, dwellMs, graceMs } = this.options;
    const before = this.under;
    this.under = value;
    // on the chart again; a popover that went away under the pointer never said so
    if (value) this.held = false;
    if (this.held) return;
    if (this.shown && sticky(this.shown)) {
      if (value && same(this.shown, value)) this.stopTimer();
      else this.settleIn(graceMs);
      return;
    }
    if (value && sticky(value) && dwellMs > 0) {
      if (!before || !same(before, value)) this.stopTimer();
      this.show(null);
      this.settleIn(dwellMs);
      return;
    }
    this.stopTimer();
    this.show(value);
  }

  /** The pointer is on the popover itself, or has left it. */
  hold(on: boolean): void {
    this.held = on;
    if (on) this.stopTimer();
    else if (this.shown) this.settleIn(this.options.graceMs);
  }

  /** Nothing is shown until the pointer moves again. */
  clear(): void {
    this.stopTimer();
    this.under = null;
    this.held = false;
    this.show(null);
  }

  /** New data for what is shown and for what is under the pointer. */
  protected refresh(update: (value: T) => T): void {
    if (this.under) this.under = update(this.under);
    if (this.shown) this.show(update(this.shown));
  }

  private show(value: T | null): void {
    if (value === this.shown) return;
    this.shown = value;
    for (const listener of [...this.listeners]) listener();
  }

  /** Shows what is under the pointer by then; a wait that is already running goes on. */
  private settleIn(ms: number): void {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.show(this.under);
    }, ms);
  }

  private stopTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
