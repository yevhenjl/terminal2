import { useSyncExternalStore } from "react";
import { DEFAULTS } from "@/config/defaults";
import { wallAlertAt } from "@/lib/alerts/levels";
import { StickyHover } from "@/lib/chart/sticky-hover";
import type { BookFrame } from "./order-book";

/** Pointer over the book strip and the frame under it; null while the pointer is elsewhere. */
export interface StripHover {
  x: number;
  y: number;
  price: number;
  frame: BookFrame;
  /**
   * Where the «алерт» button of the Wall under the pointer puts the alert (PRD §13.4), or null off the Walls. Kept while
   * the tooltip stands, even when the Wall flickers: the button must not vanish from under the pointer.
   */
  alertPrice: number | null;
}

/** The strip's tooltip: it follows the pointer and the 5 Hz frames, but on a Wall it stays, so that its button can be reached. */
export class StripHoverStore extends StickyHover<StripHover> {
  constructor() {
    super({
      sticky: (h) => h.alertPrice !== null, same: (a, b) => a.alertPrice === b.alertPrice,
      dwellMs: 0, graceMs: DEFAULTS.alerts.levelButton.graceMs,
    });
  }

  move(at: Pick<StripHover, "x" | "y" | "price">, frame: BookFrame, tickSize: string): void {
    this.over({ ...at, frame, alertPrice: wallAlertAt(frame, at.price, tickSize) });
  }

  /** A new frame while the pointer is over the strip: the tooltip follows the live book. */
  frame(frame: BookFrame, tickSize: string): void {
    this.refresh((hover) => ({ ...hover, frame, alertPrice: hover.alertPrice ?? wallAlertAt(frame, hover.price, tickSize) }));
  }
}

export function useStripHover(store: StripHoverStore): StripHover | null {
  return useSyncExternalStore(store.subscribe, store.get, () => null);
}
