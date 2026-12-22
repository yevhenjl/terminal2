import { DEFAULTS } from "@/config/defaults";
import type { AlertFiring } from "./events";
import type { PriceAlert, Side } from "@/lib/types";

/** Which side of the level the price was last seen on: −1 below, 1 above, 0 not known yet. */
export interface CrossState {
  side: -1 | 0 | 1;
  /** The price came exactly to the level from that side: the crossing is already told. */
  touched: boolean;
}

export const NO_SIDE: CrossState = { side: 0, touched: false };

/**
 * One price against a level. Coming to the level exactly is a crossing; going on beyond it is not a second one. The first
 * price only tells the side. Returns the same `state` object when nothing changed.
 */
export function cross(state: CrossState, level: number, price: number): { state: CrossState; crossed: Side | null } {
  const at = Math.sign(price - level) as CrossState["side"];
  if (state.side === 0) return { state: at === 0 ? state : { side: at, touched: false }, crossed: null };
  if (at === state.side) return { state: state.touched ? { side: at, touched: false } : state, crossed: null };
  const crossed = state.touched ? null : state.side < 0 ? "long" : "short";
  if (at === 0) return { state: state.touched ? state : { ...state, touched: true }, crossed };
  return { state: { side: at, touched: false }, crossed };
}

/** Whether an alert waits for a crossing in this direction (`long` = upwards). */
export const wants = ({ kind }: Pick<PriceAlert, "kind">, side: Side): boolean =>
  kind === "cross" || kind === (side === "long" ? "crossUp" : "crossDown");

/** A one-shot alert fires while it is active, a repeating one at most once per `alerts.repeatMin`. */
export const mayFire = ({ active, repeat, firedTs }: PriceAlert, nowMs: number): boolean =>
  active && (!repeat || firedTs === undefined || nowMs - firedTs >= DEFAULTS.alerts.repeatMin * 60_000);

/** The next firing's id. The server and the browser may both see one crossing, and give it the same id. */
export const firingId = ({ id, firedTs }: PriceAlert): string => `${id}:${firedTs ?? 0}`;

/** The firing of `alert` at `at` ms (exchange time), with the alert as it is afterwards. */
export function fire(alert: PriceAlert, at: number, side: Side, price: number, candleTime?: number): AlertFiring {
  const ts = Math.round(at); // the measured clock offset can end in half a millisecond
  return {
    ts, id: firingId(alert), alert: { ...alert, firedTs: ts, active: alert.repeat }, side, price,
    ...(candleTime !== undefined && { candleTime }),
  };
}
