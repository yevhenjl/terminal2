import { ALL_LIQUIDATIONS, parseLiquidation } from "@/lib/exchange/binance/liquidations";
import { consoleLogger, type Logger } from "@/lib/log";
import type { Side } from "@/lib/types";
import type { WsManager } from "@/lib/ws/ws-manager";
import { LiquidationWindow } from "./cascade";
import type { LiquidationsEvent, SymbolLiquidationMinute } from "./events";
import type { LiquidationStore } from "./store";

const MIN_MS = 60_000;
// Symbol-minutes kept while the database refuses writes; past it the oldest are let go
const MAX_PENDING = 5000;

export interface LiquidationTrackerOptions {
  ws: Pick<WsManager, "subscribe">;
  /** Opened at the first write. */
  store: () => LiquidationStore;
  log?: Logger;
}

/**
 * The server's side of the liquidations (PRD §8): one `!forceOrder@arr` subscription for the whole market, summed per
 * symbol, minute and side. Once a second `tick` writes what came in and returns the minutes' new totals for `/api/stream`.
 */
export class LiquidationTracker {
  /** What came since the last successful write, by symbol, minute and side. */
  private readonly pending = new Map<string, SymbolLiquidationMinute>();
  private readonly window = new LiquidationWindow();
  private unsubscribe: (() => void) | null = null;
  private failing = false;
  private invalidLogged = false;
  private readonly log: Logger;

  constructor(private readonly opts: LiquidationTrackerOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  start(): void {
    this.unsubscribe ??= this.opts.ws.subscribe("market", [ALL_LIQUIDATIONS], (message) => this.onMessage(message));
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Writes the last second's liquidations; null when there were none or the write failed (they wait for the next tick). */
  tick(ts: number): LiquidationsEvent | null {
    this.window.advance(ts);
    if (this.pending.size === 0) return null;
    try {
      const rows = this.opts.store().add([...this.pending.values()], ts);
      this.pending.clear();
      this.failing = false;
      return { ts, rows };
    } catch (error) {
      if (!this.failing) this.log.warn("liquidations: write failed, retrying every second", { error: String(error) });
      this.failing = true;
      return null;
    }
  }

  /** What was liquidated in the minute before the last tick, by side (`liq.cascade`). */
  lastMinute(symbol: string): Readonly<Record<Side, number>> {
    return this.window.sums(symbol);
  }

  private onMessage(message: unknown): void {
    const liquidation = parseLiquidation(message);
    if (!liquidation) return;
    if (liquidation === "invalid") {
      if (!this.invalidLogged) this.log.warn("liquidations: message in an unknown format skipped (logged once)", { message });
      this.invalidLogged = true;
      return;
    }
    const { symbol, side, usdt, time } = liquidation;
    this.window.add(symbol, side, usdt);
    const t = Math.floor(time / MIN_MS) * MIN_MS;
    const key = `${symbol}:${t}:${side}`;
    const row = this.pending.get(key);
    if (row) {
      row.usdt += usdt;
      row.count += 1;
      return;
    }
    if (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(key, { symbol, t, side, usdt, count: 1 });
  }
}
