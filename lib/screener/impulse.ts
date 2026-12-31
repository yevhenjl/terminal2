import { DEFAULTS } from "@/config/defaults";
import type { Settings, Side, Signal } from "@/lib/types";
import type { ImpulseRow } from "./events";
import { MinMaxWindow } from "./minmax-window";

const CFG = DEFAULTS.screener.impulse;

export type ImpulseMode = Settings["impulseMode"];

/** The window numbers of one symbol at one second, in percent (5 = 5%). */
export interface ImpulseMetrics {
  /** M↑₅ = P_now / min − 1. */
  upPct: number;
  /** M↓₅ = P_now / max − 1 (zero or negative). */
  downPct: number;
  /** (max − min) / min: the «Волатильность» measure. */
  rangePct: number;
  /** Seconds of the window's extremes, to tell which came last. */
  minSec: number;
  maxSec: number;
}

/** The window of one symbol: feeds the deques and reads M↑₅ / M↓₅ / range for the current price. */
export class ImpulseWindow {
  private readonly window: MinMaxWindow;

  constructor(private readonly windowSec: number = CFG.windowSec) {
    this.window = new MinMaxWindow(windowSec);
  }

  push(sec: number, price: number): void {
    this.window.push(sec, price);
  }

  /**
   * Rebuilds the deques from a price source (cold start fills older seconds after live ones arrived),
   * up to the second before `nowSec`: the tick of `nowSec` pushes the live price itself.
   */
  rebuild(nowSec: number, priceAt: (sec: number) => number | null): void {
    this.window.clear();
    for (let sec = nowSec - this.windowSec; sec < nowSec; sec++) {
      const price = priceAt(sec);
      if (price !== null) this.window.push(sec, price);
    }
  }

  /** The lowest price of the window; null while it is empty. */
  low(): number | null {
    return this.window.min()?.price ?? null;
  }

  metrics(price: number): ImpulseMetrics | null {
    const min = this.window.min();
    const max = this.window.max();
    if (!min || !max || min.price <= 0 || max.price <= 0) return null;
    return {
      upPct: (price / min.price - 1) * 100,
      downPct: (price / max.price - 1) * 100,
      rangePct: (max.price / min.price - 1) * 100,
      minSec: min.sec,
      maxSec: max.sec,
    };
  }
}

/**
 * The Impulse condition (PRD §10.2) as a side and a signed move in percent, or null.
 * `move`: M↑₅ ≥ 5% is long, M↓₅ ≤ −5% is short; when both hold the larger move wins.
 * `volatility`: the window's range ≥ 5%, even if the price has come back; the side is the direction
 * of the later extreme (a low after the high is a move down), the move is the range with that sign.
 */
export function impulseCondition(m: ImpulseMetrics, mode: ImpulseMode, thresholdPct: number = CFG.pct5m): { side: Side; movePct: number } | null {
  if (mode === "volatility") {
    if (m.rangePct < thresholdPct) return null;
    const side: Side = m.maxSec >= m.minSec ? "long" : "short";
    return { side, movePct: side === "long" ? m.rangePct : -m.rangePct };
  }
  const up = m.upPct >= thresholdPct;
  const down = m.downPct <= -thresholdPct;
  if (up && (!down || m.upPct >= -m.downPct)) return { side: "long", movePct: m.upPct };
  if (down) return { side: "short", movePct: m.downPct };
  return null;
}

/** The condition of a row that is active already: its own side, down to `releasePct`, so that a price around 5% does not blink. */
export function heldCondition(m: ImpulseMetrics, mode: ImpulseMode, side: Side): { side: Side; movePct: number } | null {
  if (mode === "volatility") {
    const held = impulseCondition(m, mode, CFG.releasePct);
    return held?.side === side ? held : null;
  }
  const movePct = side === "long" ? m.upPct : m.downPct;
  return Math.abs(movePct) >= CFG.releasePct ? { side, movePct } : null;
}

/** What the tracker reports for the journal and the stream. */
export type ImpulseEvent =
  /** A new Signal: journal it, send `signal` (notification). */
  | { type: "raised"; row: ImpulseRow; signal: Signal }
  /** The row went active ↔ tail, or came back within the repeat window without a new Signal. */
  | { type: "state"; row: ImpulseRow }
  /** The row left the table (tail over, or replaced by the other side). */
  | { type: "expired"; row: ImpulseRow };

interface Raised {
  ts: number;
  absMovePct: number;
  row: ImpulseRow;
}

interface SymbolEntry {
  current: ImpulseRow | null;
  /** The last Signal raised for each side, for the repeat rule. */
  last: Partial<Record<Side, Raised>>;
  /** Taken back from the journal as active: until then «no condition» only means that the price window is not filled yet. */
  heldUntil: number | null;
}

export interface ImpulseTrackerOptions {
  tailMs?: number;
  repeatMs?: number;
  stepPct?: number;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Signal lifecycle of the Impulse (PRD §10.2), one row per symbol:
 * - active while the condition holds (`heldCondition` once it is), then a grey tail for 10 minutes, then gone;
 * - a new Signal for the same symbol and side no sooner than 15 minutes after the last one, unless the
 *   move is 2.5 points beyond the last Signal's; otherwise the row comes back as the old Signal, silently;
 * - the other side is a new event and replaces the row at once (its own repeat rule still applies).
 * Pure state: time comes in as `nowMs`, so tests drive it directly.
 */
export class ImpulseTracker {
  private readonly entries = new Map<string, SymbolEntry>();
  private readonly tailMs: number;
  private readonly repeatMs: number;
  private readonly stepPct: number;

  constructor(opts: ImpulseTrackerOptions = {}) {
    this.tailMs = opts.tailMs ?? CFG.tailMin * 60_000;
    this.repeatMs = opts.repeatMs ?? CFG.repeat.minIntervalMin * 60_000;
    this.stepPct = opts.stepPct ?? CFG.repeat.stepPct;
  }

  /** How far back `restore` reads the journal: a Signal raised before that does not hold back a new one (PRD §10.2). */
  get memoryMs(): number {
    return Math.max(this.repeatMs, this.tailMs);
  }

  /**
   * Takes back what the tracker knew before a restart from the journal's lines of the last `memoryMs`, oldest first: the
   * Signals the repeat rule counts from, and the row of each symbol whose newest line is not its end. Without it a move
   * that goes on would be raised again as new. An active row stays active until its symbol's price window is filled again:
   * `release`, or the window's own length after the start.
   */
  restore(lines: readonly { raised: boolean; row: ImpulseRow }[], nowMs: number): void {
    for (const { raised, row } of lines) {
      const entry = this.entries.get(row.symbol) ?? { current: null, last: {}, heldUntil: null };
      this.entries.set(row.symbol, entry);
      if (raised) entry.last[row.side] = { ts: row.since, absMovePct: Math.abs(row.m5Pct), row };
      entry.current = row.state === "expired" ? null : row;
      entry.heldUntil = row.state === "active" ? nowMs + CFG.windowSec * 1000 : null;
    }
  }

  /** The price window of the symbol is filled: from now on «no condition» is what the prices say. */
  release(symbol: string): void {
    const entry = this.entries.get(symbol);
    if (entry) entry.heldUntil = null;
  }

  /** Every symbol the tracker remembers (a row, or repeat-rule memory). */
  symbols(): string[] {
    return [...this.entries.keys()];
  }

  /** The condition of the symbol at this second: a new Impulse from `pct5m`, its active row down to `releasePct`. */
  condition(symbol: string, m: ImpulseMetrics, mode: ImpulseMode): { side: Side; movePct: number } | null {
    const row = this.entries.get(symbol)?.current;
    return impulseCondition(m, mode) ?? (row?.state === "active" ? heldCondition(m, mode, row.side) : null);
  }

  /** The rows of the «Импульс» tab as of now. */
  rows(): ImpulseRow[] {
    const rows: ImpulseRow[] = [];
    for (const entry of this.entries.values()) if (entry.current) rows.push(entry.current);
    return rows;
  }

  /**
   * One second of one symbol. `condition` is null when the Impulse does not hold (or the symbol is not
   * scanned, e.g. its turnover fell below the floor); `r5Pct` is the simple 5-minute return.
   */
  step(symbol: string, condition: { side: Side; movePct: number } | null, r5Pct: number | null, nowMs: number): ImpulseEvent[] {
    let entry = this.entries.get(symbol);
    if (!entry) {
      if (!condition) return [];
      entry = { current: null, last: {}, heldUntil: null };
      this.entries.set(symbol, entry);
    }
    if (condition) entry.heldUntil = null;
    else if (entry.heldUntil !== null && nowMs < entry.heldUntil) return [];
    const events: ImpulseEvent[] = [];
    const current = entry.current;

    if (condition) {
      const { side, movePct } = condition;
      const abs = Math.abs(movePct);
      const last = entry.last[side];
      const fresh = !last || nowMs - last.ts >= this.repeatMs;
      const stepped = last !== undefined && abs >= last.absMovePct + this.stepPct;
      const live = { m5Pct: round2(movePct), r5Pct: r5Pct === null ? null : round2(r5Pct) };

      const same = current !== null && current.side === side && current.id === last?.row.id;
      if (same && !stepped && (current.state === "active" || !fresh)) {
        // the same Signal goes on (or wakes from its tail within 15 minutes): refresh the numbers
        const woke = current.state === "tail";
        entry.current = { ...current, ...live, state: "active", tailSince: null };
        if (woke) events.push({ type: "state", row: entry.current });
      } else {
        const replaced = fresh || stepped;
        // the row's Signal ends here when the other side takes over or a new Signal of this side replaces it,
        // so every Signal gets its last journal line
        if (current && (current.side !== side || replaced)) {
          events.push({ type: "expired", row: { ...current, state: "expired" } });
        }
        if (replaced) {
          const row: ImpulseRow = {
            id: `impulse5m-${symbol}-${side}-${nowMs}`, symbol, side, state: "active", ...live, since: nowMs, tailSince: null, oiChg15mPct: null, rvol5m: null,
          };
          entry.current = row;
          entry.last[side] = { ts: nowMs, absMovePct: abs, row };
          const signal: Signal = { id: row.id, ts: nowMs, symbol, kind: "impulse5m", side, movePct: row.m5Pct };
          events.push({ type: "raised", row, signal });
        } else {
          // within 15 minutes and not 2.5 points further: the previous Signal is back, no notification
          entry.current = { ...last!.row, ...live, state: "active", tailSince: null };
          events.push({ type: "state", row: entry.current });
        }
      }
    } else if (current?.state === "active") {
      entry.current = { ...current, state: "tail", tailSince: nowMs };
      events.push({ type: "state", row: entry.current });
    } else if (current?.state === "tail" && nowMs - (current.tailSince ?? nowMs) >= this.tailMs) {
      entry.current = null;
      events.push({ type: "expired", row: { ...current, state: "expired" } });
    }

    this.prune(symbol, entry, nowMs);
    return events;
  }

  /** Forgets repeat-rule memory once it can no longer suppress anything. */
  private prune(symbol: string, entry: SymbolEntry, nowMs: number): void {
    for (const side of ["long", "short"] as const) {
      const last = entry.last[side];
      if (last && nowMs - last.ts >= this.repeatMs && entry.current?.id !== last.row.id) delete entry.last[side];
    }
    if (!entry.current && !entry.last.long && !entry.last.short) this.entries.delete(symbol);
  }
}
