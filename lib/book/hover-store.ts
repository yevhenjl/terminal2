import { useSyncExternalStore } from "react";
import type { BookFrame } from "./order-book";

/** Pointer over the book strip and the frame under it; null while the pointer is elsewhere. */
export interface StripHover {
  x: number;
  y: number;
  price: number;
  frame: BookFrame;
}

/**
 * The strip tooltip's own little store: the pointer moves and the 5 Hz frames re-render only the tooltip, never the
 * whole chart component.
 */
export class StripHoverStore {
  private value: StripHover | null = null;
  private readonly listeners = new Set<() => void>();

  get = (): StripHover | null => this.value;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  set(value: StripHover | null): void {
    if (value === this.value) return;
    this.value = value;
    for (const fn of this.listeners) fn();
  }

  /** A new frame while the pointer is over the strip: the tooltip follows the live book. */
  frame(frame: BookFrame): void {
    if (this.value) this.set({ ...this.value, frame });
  }
}

export function useStripHover(store: StripHoverStore): StripHover | null {
  return useSyncExternalStore(store.subscribe, store.get, () => null);
}
