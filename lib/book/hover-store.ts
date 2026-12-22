import { useSyncExternalStore } from "react";
import { DEFAULTS } from "@/config/defaults";
import { isAhead, type WallAlert } from "@/lib/alerts/levels";
import { StickyHover } from "@/lib/chart/sticky-hover";
import type { BookFrame } from "./order-book";

/** Pointer over the book strip and the frame under it; null while the pointer is elsewhere. */
export interface StripHover {
  x: number;
  y: number;
  price: number;
  frame: BookFrame;
  /** What the «Алерт» button of the Wall under the pointer creates (PRD §13.4), or null: no button. */
  alert: WallAlert | null;
}

/** The alert to offer at a price of the strip. */
export type WallAlertOffer = (frame: BookFrame, price: number) => WallAlert | null;

/** The strip's tooltip: it follows the pointer and the 5 Hz frames, but with a button it stays, so that it can be reached. */
export class StripHoverStore extends StickyHover<StripHover> {
  constructor() {
    super({
      sticky: (h) => h.alert !== null, same: (a, b) => a.alert?.price === b.alert?.price,
      dwellMs: 0, graceMs: DEFAULTS.alerts.levelButton.graceMs,
    });
  }

  move(at: Pick<StripHover, "x" | "y" | "price">, frame: BookFrame, offer: WallAlertOffer): void {
    this.over({ ...at, frame, alert: offer(frame, at.price) });
  }

  /**
   * A new frame while the pointer is over the strip: the tooltip follows the live book. The button stays when the Wall
   * flickers, so that it does not vanish from under the pointer, and goes when the price has come to it.
   */
  frame(frame: BookFrame, offer: WallAlertOffer): void {
    this.refresh((hover) => {
      const kept = hover.alert && isAhead(hover.alert, frame.mid) ? hover.alert : null;
      return { ...hover, frame, alert: kept ?? offer(frame, hover.price) };
    });
  }
}

export function useStripHover(store: StripHoverStore): StripHover | null {
  return useSyncExternalStore(store.subscribe, store.get, () => null);
}
