import type { EndedPlan, ReversalEvent, ReversalRow } from "@/lib/reversal/events";
import type { BreakoutRow, DiffEvent, HourMoveRow, ImpulseRow, SignalEvent, SnapshotEvent, WarmupStatus } from "@/lib/screener/events";
import type { Side } from "@/lib/types";

/**
 * The browser's copy of the Signal rows («Рекомендуемые», PRD §10.4–10.5): the `snapshot` sets them,
 * `diff` changes them (`reversal` those of the Reversal Setups), `signal` bumps a counter that the button's pulse keys on.
 * Shaped for `useSyncExternalStore`, like `AssetStore`.
 */
export class SignalStore {
  private readonly impulses = new Map<string, ImpulseRow>();
  private cache: ImpulseRow[] | null = [];
  /** «10% за час» by symbol. */
  private readonly hourMoves = new Map<string, HourMoveRow>();
  private hourMoveCache: HourMoveRow[] | null = [];
  /** Breakout rows by `SYMBOL:side`. */
  private readonly breakouts = new Map<string, BreakoutRow>();
  private breakoutCache: BreakoutRow[] | null = [];
  /** Reversal Setups by symbol. */
  private readonly reversals = new Map<string, ReversalRow>();
  private reversalCache: ReversalRow[] | null = [];
  /** Reversal plans that ended in the last minutes. */
  private endedPlans: EndedPlan[] = [];
  private warmupStatus: WarmupStatus = { ready: 0, total: 0 };
  private pulse = 0;
  private lastSignal: SignalEvent["signal"] | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly signalListeners = new Set<(signal: SignalEvent["signal"]) => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Called once for every new Signal (the `signal` event), for the sound and the browser notification. */
  onSignal = (listener: (signal: SignalEvent["signal"]) => void): (() => void) => {
    this.signalListeners.add(listener);
    return () => this.signalListeners.delete(listener);
  };

  getImpulses = (): ImpulseRow[] => (this.cache ??= [...this.impulses.values()]);

  /** Without the coins whose Impulse of the same side is in the table: that row says more. */
  getHourMoves = (): HourMoveRow[] =>
    (this.hourMoveCache ??= [...this.hourMoves.values()].filter((r) => this.impulses.get(r.symbol)?.side !== r.side));

  getBreakouts = (): BreakoutRow[] => (this.breakoutCache ??= [...this.breakouts.values()]);

  getReversals = (): ReversalRow[] => (this.reversalCache ??= [...this.reversals.values()]);

  getEndedPlans = (): EndedPlan[] => this.endedPlans;

  getWarmup = (): WarmupStatus => this.warmupStatus;

  /** Grows by one with every new Signal; the button restarts its pulse animation on a change. */
  getPulse = (): number => this.pulse;

  getLastSignal = (): SignalEvent["signal"] | null => this.lastSignal;

  applySnapshot(event: Pick<SnapshotEvent, "impulses"> & Partial<Pick<SnapshotEvent, "hourMoves" | "breakouts" | "reversals" | "endedPlans" | "warmup">>): void {
    this.impulses.clear();
    for (const row of event.impulses) if (row.state !== "expired") this.impulses.set(row.symbol, row);
    this.hourMoves.clear();
    for (const row of event.hourMoves ?? []) this.hourMoves.set(row.symbol, row);
    this.breakouts.clear();
    for (const row of event.breakouts ?? []) if (row.state !== "expired") this.breakouts.set(breakoutKey(row), row);
    this.reversals.clear();
    for (const row of event.reversals ?? []) this.reversals.set(row.symbol, row);
    this.reversalCache = null;
    this.endedPlans = event.endedPlans ?? [];
    this.warmupStatus = event.warmup ?? { ready: 0, total: 0 };
    this.changed();
  }

  applyReversals({ rows, removed, endedPlans }: Pick<ReversalEvent, "rows" | "removed" | "endedPlans">): void {
    for (const symbol of removed) this.reversals.delete(symbol);
    for (const row of rows) this.reversals.set(row.symbol, row);
    this.reversalCache = null;
    if (endedPlans) this.endedPlans = endedPlans;
    this.emit();
  }

  applyDiff(event: DiffEvent): void {
    for (const symbol of event.removed) this.impulses.delete(symbol);
    for (const row of event.impulses) {
      if (row.state === "expired") this.impulses.delete(row.symbol);
      else this.impulses.set(row.symbol, row);
    }
    for (const symbol of event.removedHourMoves) this.hourMoves.delete(symbol);
    for (const row of event.hourMoves) this.hourMoves.set(row.symbol, row);
    for (const key of event.removedBreakouts) this.breakouts.delete(key);
    for (const row of event.breakouts) {
      if (row.state === "expired") this.breakouts.delete(breakoutKey(row));
      else this.breakouts.set(breakoutKey(row), row);
    }
    if (event.warmup) this.warmupStatus = event.warmup;
    this.changed();
  }

  applySignal(event: SignalEvent): void {
    this.pulse++;
    this.lastSignal = event.signal;
    this.emit();
    for (const listener of this.signalListeners) {
      try {
        listener(event.signal);
      } catch (error) {
        console.warn("signal listener failed:", error);
      }
    }
  }

  private changed(): void {
    this.cache = null;
    this.hourMoveCache = null;
    this.breakoutCache = null;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export const breakoutKey = (row: Pick<BreakoutRow, "symbol" | "side">): string => `${row.symbol}:${row.side}`;

/**
 * What the counter on the «Рекомендуемые» button shows (PRD §9): active rows of the «Импульс» tab plus Breakouts that are
 * breaking or confirmed («Готовится» and «Ложный пробой» are not something to act on now).
 */
export function activeCount(rows: readonly Pick<ImpulseRow | HourMoveRow, "state">[], breakouts: readonly BreakoutRow[] = []): number {
  return rows.filter((r) => r.state === "active").length
    + breakouts.filter((b) => b.state === "breaking" || b.state === "confirmed").length;
}

/** SR of a signal row: the symbol's smoothed SR when it was scored for the row's side, else undefined. */
export function rowSr(scores: Readonly<Record<string, { sr: number; side: Side }>>, symbol: string, side: Side): number | undefined {
  const s = scores[symbol];
  return s && s.side === side ? s.sr : undefined;
}

/**
 * The Breakout tab of one side (PRD §10.3, §10.6): by the symbol's smoothed SR (`scores` of the last rating) when it
 * was scored for this side; rows without such SR (warming up, filtered out, rated for the other side) after the rated
 * ones. Ties, and the rows without SR, by Breakout Strength, then the symbol, so the order is stable.
 */
export function sortBreakouts(
  rows: readonly BreakoutRow[], side: Side, scores: Readonly<Record<string, { sr: number; side: Side }>> = {},
): BreakoutRow[] {
  const sr = (r: BreakoutRow) => rowSr(scores, r.symbol, r.side) ?? -Infinity;
  return rows
    .filter((r) => r.side === side)
    .sort((a, b) => sr(b) - sr(a) || b.strength - a.strength || a.symbol.localeCompare(b.symbol));
}

/**
 * The asset list's mark of a symbol (PRD §9): ⚡ Impulse, ▲ / ▼ a Breakout long / short that has not failed.
 */
export function signalBadges(impulses: readonly ImpulseRow[], breakouts: readonly BreakoutRow[]): Map<string, string> {
  const out = new Map<string, string>();
  const add = (symbol: string, mark: string) => {
    const now = out.get(symbol) ?? "";
    if (!now.includes(mark)) out.set(symbol, now + mark);
  };
  for (const r of impulses) add(r.symbol, "⚡");
  for (const b of breakouts) if (b.state !== "failed") add(b.symbol, b.side === "long" ? "▲" : "▼");
  return out;
}

/**
 * The «Импульс ≥5%/5m» tab order (PRD §10.2), hour moves among the Impulses: signal time, newest first, then the larger move;
 * the symbol last, so the order is stable.
 */
export function sortImpulses<T extends ImpulseRow | HourMoveRow>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => b.since - a.since || Math.abs(movePct(b)) - Math.abs(movePct(a)) || a.symbol.localeCompare(b.symbol));
}

/** M₅ of an Impulse, the move of the hour of an hour move. */
export const movePct = (row: ImpulseRow | HourMoveRow): number => ("m60Pct" in row ? row.m60Pct : row.m5Pct);

/** Whole minutes since the signal, for «сигнал X мин назад». */
export function minutesAgo(since: number, now: number): number {
  return Math.max(0, Math.floor((now - since) / 60_000));
}
