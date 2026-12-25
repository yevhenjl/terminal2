import type { Hint } from "@/lib/types";

/** The pointer over a hint marker: where, and the Hints behind it. */
export interface HintHover {
  x: number;
  y: number;
  hints: readonly Hint[];
}

/** A chart tooltip's own store: pointer moves re-render only the tooltip, never the chart component. */
export class HoverStore<T> {
  private value: T | null = null;
  private readonly listeners = new Set<() => void>();

  get = (): T | null => this.value;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(value: T | null): void {
    if (value === this.value) return;
    this.value = value;
    for (const listener of this.listeners) listener();
  }
}

export class HintHoverStore extends HoverStore<HintHover> {}
