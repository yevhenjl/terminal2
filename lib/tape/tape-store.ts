import { DEFAULTS } from "@/config/defaults";
import type { AggTrade } from "@/lib/chart/agg-delta";
import { BigTradeTape, type Print } from "./tape";

export interface TapeSnapshot {
  rows: readonly Print[];
  bubbles: readonly Print[];
  /** Tape threshold in force, USDT. */
  threshold: number;
}

type TradeSource = { subscribeTrades: (listener: (trade: AggTrade) => void) => () => void };

/**
 * The big-trade tape of the shown symbol as an observable store: the aggTrades of the symbol's `LiveTicker` go in,
 * and readers (the tape list, the chart circles) are told at most every `tape.redrawMs`, so a burst of prints is one
 * redraw. `snapshot` keeps its identity between changes, as `useSyncExternalStore` requires.
 */
export class TapeStore {
  readonly tape = new BigTradeTape();
  private current: TapeSnapshot;
  private readonly listeners = new Set<() => void>();
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private off: (() => void) | null = null;

  constructor(readonly symbol: string, private readonly source: TradeSource, private readonly redrawMs = DEFAULTS.tape.redrawMs) {
    this.current = { rows: [], bubbles: [], threshold: this.tape.threshold() };
  }

  start(): void {
    this.off?.();
    this.off = this.source.subscribeTrades((trade) => {
      if (this.tape.add(trade)) this.schedule();
    });
  }

  stop(): void {
    this.off?.();
    this.off = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Average 1m turnover over the last hour, USDT; a changed threshold is published with the next redraw. */
  setTurnover(qvPerMin: number | null): void {
    this.tape.setTurnover(qvPerMin);
    if (this.tape.threshold() !== this.current.threshold) this.schedule();
  }

  snapshot = (): TapeSnapshot => this.current;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private schedule(): void {
    this.dirty = true;
    if (this.timer) return;
    this.flush();
    // the first change goes out at once; the ones that follow within `redrawMs` are folded into one
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.dirty) this.schedule();
    }, this.redrawMs);
  }

  private flush(): void {
    this.dirty = false;
    this.current = { rows: this.tape.rows(), bubbles: this.tape.bubbles(), threshold: this.tape.threshold() };
    for (const listener of [...this.listeners]) listener();
  }
}
