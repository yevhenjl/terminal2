// «10% за час» (PRD §10.2.1, H33): the slow moves that the Impulse of 5 minutes tells of late or never. Rows of their own, not
// Impulses: the rating, the Candidates, the Reversal Setups and the backtest were made for a move of 5 minutes and do not see them.

import { DEFAULTS } from "@/config/defaults";
import { tfMs } from "@/lib/chart/countdown";
import { makeHint } from "@/lib/hints/rules";
import type { Hint, Side } from "@/lib/types";
import type { HourMoveRow } from "./events";

const CFG = DEFAULTS.screener.hourMove;
const HOUR_MS = 3_600_000;

const round2 = (x: number) => Math.round(x * 100) / 100;

/** One row a coin: active while the move holds, grey for `tailMin` after, then gone. */
export class HourMoveTracker {
  /** How far back the Hints of a coin keep a new one silent: `toldOf` needs them after a restart. */
  static readonly memoryMs = CFG.repeatHours * HOUR_MS;

  private readonly current = new Map<string, HourMoveRow>();
  /** When a coin and side was last told of, by this rule or by an Impulse. */
  private readonly told = new Map<string, Partial<Record<Side, number>>>();

  toldOf(symbol: string, side: Side, ts: number): void {
    const last = this.told.get(symbol);
    this.told.set(symbol, { ...last, [side]: Math.max(ts, last?.[side] ?? -Infinity) });
  }

  rows(): HourMoveRow[] {
    return [...this.current.values()];
  }

  /** Every coin with a row or a message that still keeps the next one silent. */
  symbols(): string[] {
    return [...new Set([...this.current.keys(), ...this.told.keys()])];
  }

  /** One second of one coin; `condition` is null when it has not moved enough or is not scanned. Returns the row to tell of. */
  step(symbol: string, condition: { side: Side; movePct: number } | null, ts: number): HourMoveRow | null {
    const row = this.current.get(symbol);
    if (!condition) {
      if (row?.state === "active") this.current.set(symbol, { ...row, state: "tail", tailSince: ts });
      else if (row && ts - (row.tailSince ?? ts) >= CFG.tailMin * 60_000) this.current.delete(symbol);
      this.forget(symbol, ts);
      return null;
    }
    const { side, movePct } = condition;
    const next: HourMoveRow = row?.side === side
      ? { ...row, state: "active", m60Pct: round2(movePct), tailSince: null }
      : { id: `move60m-${symbol}-${side}-${ts}`, symbol, side, state: "active", m60Pct: round2(movePct), since: ts, tailSince: null, oiChg15mPct: null };
    this.current.set(symbol, next);
    if (ts - (this.told.get(symbol)?.[side] ?? -Infinity) < HourMoveTracker.memoryMs) return null;
    this.toldOf(symbol, side, ts);
    return next;
  }

  private forget(symbol: string, ts: number): void {
    const told = this.told.get(symbol);
    if (told && ts - Math.max(told.long ?? -Infinity, told.short ?? -Infinity) >= HourMoveTracker.memoryMs) this.told.delete(symbol);
  }
}

export function hourMoveHint({ id, symbol, side, m60Pct }: HourMoveRow, ts: number): Hint {
  // a row that goes on for a day is told of again under the same id: the time keeps the two Hints apart
  return makeHint({ ruleId: "H33", ts, symbol, tf: "5m", candleTime: Math.floor(ts / tfMs("5m")) * tfMs("5m"), eventId: `${id}:${ts}`, payload: { symbol, side, pct: m60Pct } });
}
