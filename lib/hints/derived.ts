import type { AlertFiring } from "@/lib/alerts/events";
import { tfMs } from "@/lib/chart/countdown";
import type { BreakoutEvent } from "@/lib/screener/breakout";
import type { BreakoutRow, ImpulseRow } from "@/lib/screener/events";
import type { ImpulseEvent } from "@/lib/screener/impulse";
import type { Hint, TF } from "@/lib/types";
import { makeHint } from "./rules";

const candleOf = (ts: number, tf: TF) => Math.floor(ts / tfMs(tf)) * tfMs(tf);
// A Breakout keeps one Signal id through its states, so the event is the Signal entering the state
const breakoutEventId = (row: Pick<BreakoutRow, "id" | "state">) => `${row.id}:${row.state}`;

/**
 * Hints derived from Market Events (PRD §11.2): one per event, no cooldown of their own.
 * - Breakout entering «Готовится» → H01 (long) / H02 (short), «Подтверждён» → H03, «Ложный пробой» → H04;
 * - a new Impulse → H05;
 * - a Price Alert firing → H27.
 */
export function breakoutHint(event: BreakoutEvent, ts: number): Hint | null {
  if (event.type === "expired") return null;
  const { row, memo } = event;
  const { symbol, side, level } = row;
  const base = { ts, symbol, tf: "15m" as const, candleTime: candleOf(ts, "15m"), eventId: breakoutEventId(row) };
  switch (row.state) {
    case "preparing":
      return makeHint({ ...base, ruleId: side === "long" ? "H01" : "H02", payload: { side, level, dist: Math.abs(row.distPct), strength: row.strength } });
    case "confirmed":
      // the candle that confirmed it is the one that just closed
      return makeHint({ ...base, candleTime: memo.seenClosedT, ruleId: "H03", payload: { side, level, rvol: row.rvol ?? "—", strength: row.strength } });
    case "failed":
      return makeHint({ ...base, ruleId: "H04", payload: { side, level } });
    default:
      return null;
  }
}

export function impulseHint(event: ImpulseEvent, ts: number): Hint | null {
  if (event.type !== "raised") return null;
  const { row } = event;
  return makeHint({
    ruleId: "H05", ts, symbol: row.symbol, tf: "5m", candleTime: candleOf(ts, "5m"), eventId: row.id,
    payload: { side: row.side, pct: row.m5Pct },
  });
}

/** Made by the server and, for a crossing the page saw first, by the page: the same Hint, by its id. */
export function alertHint({ id, ts, alert: { symbol, price, tf }, side, price: last, candleTime }: AlertFiring): Hint {
  return makeHint({
    ruleId: "H27", ts, symbol, eventId: id, ...(tf !== undefined && { tf }), ...(candleTime !== undefined && { candleTime }),
    payload: { symbol, side, price, last, ...(tf !== undefined && { tf }) },
  });
}

/**
 * Whether what a critical derived Hint says is still so: the Breakout is still «Подтверждён», the Impulse is still in
 * its table (its grey tail included). Its card leaves the chart when it no longer is. A fired alert waits for a click.
 */
export function derivedHolds(hint: Hint, impulses: readonly ImpulseRow[], breakouts: readonly BreakoutRow[]): boolean {
  if (hint.ruleId === "H27") return true;
  if (hint.ruleId === "H05") return impulses.some((r) => r.id === hint.eventId);
  return breakouts.some((r) => breakoutEventId(r) === hint.eventId);
}
