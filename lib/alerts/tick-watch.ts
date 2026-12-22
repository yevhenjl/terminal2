import type { PriceAlert } from "@/lib/types";
import { cross, fire, mayFire, NO_SIDE, wants, type CrossState } from "./crossing";
import type { AlertFiring } from "./events";

/**
 * The browser's check of the shown symbol's tick alerts on every trade (PRD §13.4): the server sees a price a second, so
 * this one is faster, and sees a wick between two of its prices.
 */
export class TickWatch {
  private states = new Map<string, { price: number; cross: CrossState }>();

  /** One price; `alerts` are the active ones of its symbol. */
  step(alerts: readonly PriceAlert[], price: number, nowMs: number): AlertFiring[] {
    const next: typeof this.states = new Map();
    const firings: AlertFiring[] = [];
    for (const alert of alerts) {
      if (alert.trigger !== "tick") continue;
      const known = this.states.get(alert.id);
      // a moved alert starts over: the price did not cross it, it crossed the price
      const { state, crossed } = cross(known?.price === alert.price ? known.cross : NO_SIDE, alert.price, price);
      next.set(alert.id, { price: alert.price, cross: state });
      if (crossed && wants(alert, crossed) && mayFire(alert, nowMs)) firings.push(fire(alert, nowMs, crossed, price));
    }
    this.states = next;
    return firings;
  }
}
