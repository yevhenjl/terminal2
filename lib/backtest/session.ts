import { DEFAULTS } from "@/config/defaults";
import type { BacktestMetrics, BacktestParams, BacktestReport, BacktestTrade, BreakoutState } from "@/lib/types";
import { BarrierSimulator, type Entry } from "./barriers";
import type { SymbolHistory } from "./history";
import { metricsByEvent } from "./metrics";
import { byEntry } from "./order";
import { replay, type Replayed } from "./replay";

export type RunTrade = Omit<BacktestTrade, "runId">;

/** To the worker: first `params`, then the symbols one after another, then `finish`. */
export type SessionRequest =
  | { type: "params"; params: BacktestParams }
  | { type: "symbol"; history: SymbolHistory }
  | { type: "finish" };

export interface SessionResult {
  trades: RunTrade[];
  metrics: Record<string, BacktestMetrics>;
  skipped: BacktestReport["skipped"];
}

/** From the worker: how far the current symbol is (0…1), that it is done, and the result after `finish`. */
export type SessionReply =
  | { type: "progress"; symbol: string; part: number }
  | { type: "symbolDone"; symbol: string }
  | { type: "result"; result: SessionResult };

const TRADED: readonly BreakoutState[] = DEFAULTS.backtest.breakoutStates;

/** The Signal of a tracker's event as an entry; null for one nobody would trade (the end of a row, «Ложный пробой»). */
export function entryOf({ kind, ts, event }: Replayed): Entry | null {
  if (kind === "impulse5m") return event.type === "raised" ? { event: kind, side: event.row.side, signalTs: ts, strength: null } : null;
  const { state, side, strength } = event.row;
  return state !== "expired" && TRADED.includes(state) ? { event: `${kind}:${state}`, side, signalTs: ts, strength } : null;
}

/** The work of the backtest's thread: replays symbols one by one and keeps their trades. Knows nothing of threads or files. */
export class BacktestSession {
  private params: BacktestParams | null = null;
  private trades: RunTrade[] = [];
  private readonly skipped = { unfinished: 0, hole: 0, noAtr: 0 };

  constructor(private readonly reply: (message: SessionReply) => void) {}

  handle(request: SessionRequest): void {
    if (request.type === "params") {
      this.params = request.params;
      return;
    }
    if (!this.params) throw new Error("the parameters come first");
    if (request.type === "symbol") return this.run(request.history, this.params);
    this.trades.sort(byEntry);
    this.reply({ type: "result", result: { trades: this.trades, metrics: metricsByEvent(this.trades, this.params), skipped: this.skipped } });
  }

  private run(history: SymbolHistory, params: BacktestParams): void {
    const { symbol, minutes } = history;
    const simulator = new BarrierSimulator(minutes);
    const last = minutes.t.at(-1) ?? 0;
    replay(history, {
      impulse: params.events.includes("impulse5m"),
      breakout: params.events.includes("breakout15m"),
      impulseMode: params.impulseMode,
      onDay: (day) => this.reply({ type: "progress", symbol, part: (day - history.from) / Math.max(1, last - history.from) }),
    }, (replayed) => {
      // the days before the period only bring the state machines up to date
      if (replayed.ts < params.from || replayed.ts >= params.to) return;
      const entry = entryOf(replayed);
      if (!entry) return;
      const trade = simulator.trade(symbol, entry, params);
      if (typeof trade === "string") this.skipped[trade]++;
      else this.trades.push(trade);
    });
    this.reply({ type: "symbolDone", symbol });
  }
}
