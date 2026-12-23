// The state of the manual position calculator (PRD §10.7, `Shift+click`): the entry, then the stop, and the candles that the
// takes are looked for in. One for the page, until Esc or a reload; it belongs to the symbol it was started on.

import { DEFAULTS } from "@/config/defaults";
import { scoredZones, type ScoredZone } from "@/lib/levels/zones";
import type { Candle, HtfTF, TF } from "@/lib/types";
import { M5_MS } from "./leg";
import { manualPlan, type ManualPlan } from "./manual";
import type { ChartPlan, PlanEdits } from "./plan-lines";

const BARS = DEFAULTS.reversal.manual.bars;
const MIN_MS = 60_000;
const DAY_MS = 86_400_000;

export interface CalculatorEntry {
  symbol: string;
  price: number;
  /** When the candle of the entry closed; now for the one still forming. */
  t: number;
  tickSize: string;
  /** Median spread now, bps; null = unknown. */
  spreadBps: number | null;
}

/** What was known at the entry; null = could not be loaded. */
export interface CalculatorMarket {
  candles5m: readonly Candle[];
  candles1m: readonly Candle[] | null;
  zones: readonly ScoredZone[] | null;
}

export interface CalculatorState {
  id: string;
  entry: CalculatorEntry;
  /** Null until the second click. */
  sl: number | null;
  market: CalculatorMarket | "loading" | "failed";
}

export type LoadKlines = (symbol: string, tf: TF | HtfTF, limit: number, signal: AbortSignal, endTime: number) => Promise<Candle[]>;

/** The candles as they stood at `t`: none that opened later, and closed only when their time was over by then. */
const asOf = (candles: readonly Candle[], stepMs: number, t: number): Candle[] =>
  candles.filter((k) => k.t < t).map((k) => ({ ...k, closed: k.t + stepMs <= t }));

export class PositionCalculator {
  private state: CalculatorState | null = null;
  private request: AbortController | null = null;
  private count = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly load: LoadKlines, private readonly edits: PlanEdits) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): CalculatorState | null => this.state;

  /** `Shift+click`: a new entry; whatever was there before is gone. */
  start(entry: CalculatorEntry): void {
    this.drop();
    this.set({ id: `manual:${++this.count}`, entry, sl: null, market: "loading" });
    void this.loadMarket();
  }

  /** The next click. One on the entry itself says nothing about the side of the trade: the calculator goes on waiting. */
  setStop(price: number): void {
    if (this.state && price !== this.state.entry.price) this.set({ ...this.state, sl: price });
  }

  retry(): void {
    if (this.state?.market !== "failed") return;
    this.set({ ...this.state, market: "loading" });
    void this.loadMarket();
  }

  cancel(): void {
    if (!this.state) return;
    this.drop();
    this.set(null);
  }

  private drop(): void {
    this.request?.abort();
    this.request = null;
    if (this.state) this.edits.set(this.state.id, null);
  }

  private async loadMarket(): Promise<void> {
    const { id, entry: { symbol, t } } = this.state!;
    const request = (this.request = new AbortController());
    const klines = async (tf: TF | HtfTF, stepMs: number, limit: number) => asOf(await this.load(symbol, tf, limit, request.signal, t - 1), stepMs, t);
    // the takes do without the 1m candles (no VWAP, no POC) and the zones, but not without the 5m ones
    const [m5, m1, d1] = await Promise.allSettled([
      klines("5m", M5_MS, BARS.m5), klines("1m", MIN_MS, BARS.m1), klines("1d", DAY_MS, DEFAULTS.levels.historyBars["1d"]),
    ]);
    if (this.state?.id !== id || request.signal.aborted) return;
    this.set({
      ...this.state,
      market: m5.status === "rejected" ? "failed" : {
        candles5m: m5.value, candles1m: m1.status === "fulfilled" ? m1.value : null,
        zones: d1.status === "fulfilled" ? scoredZones(d1.value, "1d", t) : null,
      },
    });
  }

  private set(state: CalculatorState | null): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

/** The plan of the calculator with the trader's current risk and fee; null before the stop, the candles, or without ATR₅. */
export function calculatorPlan({ entry, sl, market }: CalculatorState, { riskUsdt, takerFeeBps }: { riskUsdt: number; takerFeeBps: number }): ManualPlan | null {
  if (sl === null || typeof market === "string") return null;
  return manualPlan({
    entry: entry.price, entryT: entry.t, sl, tickSize: entry.tickSize, spreadBps: entry.spreadBps, takerFeeBps, riskUsdt,
    candles5m: market.candles5m, candles1m: market.candles1m ?? [], zones: market.zones ?? [],
  });
}

/** The plan as the chart draws it and lets its lines be dragged, like the one of a Trigger. */
export const calculatorRow = ({ id, entry }: CalculatorState, { plan }: ManualPlan): ChartPlan =>
  ({ id, symbol: entry.symbol, state: "trigger", plan, level: null, b: plan.anchorB, manual: true });
