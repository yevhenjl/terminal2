// The state of the manual position calculator (PRD §10.7, `Shift+click`): the entry, then the stop, and the candles that the
// takes are looked for in. One for the page, until Esc or a reload; it belongs to the symbol it was started on.

import { DEFAULTS } from "@/config/defaults";
import { roundToTick } from "@/lib/fib/levels";
import { scoredZones, type ScoredZone } from "@/lib/levels/zones";
import type { JournalTrade } from "@/lib/trades/trade";
import type { Candle, HtfTF, Settings, TF } from "@/lib/types";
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
  /** Its record in «Журнал», once «Записать» was answered: kept here, as the card goes away with the coin on the chart. */
  recorded?: JournalTrade;
}

export type LoadKlines = (symbol: string, tf: TF | HtfTF, limit: number, signal: AbortSignal, endTime: number) => Promise<Candle[]>;

/** When a click on this candle enters: at its close, or now while it is forming. Whole ms: the clock offset has halves, `endTime` must not. */
export const entryTime = (candleT: number, stepMs: number, nowMs: number): number => Math.min(candleT + stepMs, Math.max(Math.floor(nowMs), candleT + 1));

const closedBy = (candles: readonly Candle[], stepMs: number, t: number): Candle[] => candles.filter((k) => k.t + stepMs <= t);

/** The 1m candles as they stood at `t`. The minute of `t` itself counts only while it is still forming: whole, it holds what came after. */
const minutesAt = (candles: readonly Candle[], t: number): Candle[] =>
  candles.filter((k) => k.t + MIN_MS <= t || (k.t < t && !k.closed));

/**
 * The 5m candles as they stood at `t`. The one that `t` falls in may have gone on since (an entry on an old 1m candle, a late
 * retry), so it is made of its minutes up to then, and left out without them.
 */
function fivesAt(candles: readonly Candle[], minutes: readonly Candle[], t: number): Candle[] {
  const from = Math.floor(t / M5_MS) * M5_MS;
  const parts = minutes.filter((k) => k.t >= from);
  const closed = closedBy(candles, M5_MS, t);
  if (parts.length === 0) return closed;
  const sum = (of: "v" | "qv" | "takerBuyQv" | "trades") => parts.reduce((s, k) => s + k[of], 0);
  return [...closed, {
    t: from, o: parts[0].o, h: Math.max(...parts.map((k) => k.h)), l: Math.min(...parts.map((k) => k.l)), c: parts.at(-1)!.c,
    v: sum("v"), qv: sum("qv"), takerBuyQv: sum("takerBuyQv"), trades: sum("trades"), closed: false,
  }];
}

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

  /** The symbol's tickSize is known: an entry made before it stands on the real tick from now on. */
  setTickSize(symbol: string, tickSize: string): void {
    const { state } = this;
    if (state?.entry.symbol !== symbol || state.entry.tickSize === tickSize) return;
    const at = (price: number) => roundToTick(price, tickSize);
    this.set({ ...state, entry: { ...state.entry, price: at(state.entry.price), tickSize }, sl: state.sl === null ? null : at(state.sl) });
  }

  retry(): void {
    if (this.state?.market !== "failed") return;
    this.set({ ...this.state, market: "loading" });
    void this.loadMarket();
  }

  /** «Записать»: `send` puts the plan of now into the journal; a plan started meanwhile is another one. */
  async record(send: () => Promise<JournalTrade>): Promise<JournalTrade> {
    const id = this.state?.id;
    const recorded = await send();
    if (this.state && this.state.id === id) this.set({ ...this.state, recorded });
    return recorded;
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
    const klines = (tf: TF | HtfTF, limit: number) => this.load(symbol, tf, limit, request.signal, t - 1);
    // the takes do without the 1m candles (no VWAP, no POC) and the zones, but not without the 5m ones
    const [m5, m1, d1] = await Promise.allSettled([
      klines("5m", BARS.m5), klines("1m", BARS.m1), klines("1d", DEFAULTS.levels.historyBars["1d"]),
    ]);
    if (this.state?.id !== id || request.signal.aborted) return;
    const candles1m = m1.status === "fulfilled" ? minutesAt(m1.value, t) : null;
    this.set({
      ...this.state,
      market: m5.status === "rejected" ? "failed" : {
        candles5m: fivesAt(m5.value, candles1m ?? [], t), candles1m,
        // of the day of `t` only its open is read
        zones: d1.status === "fulfilled" ? scoredZones(d1.value.map((k) => ({ ...k, closed: k.t + DAY_MS <= t })), "1d", t) : null,
      },
    });
  }

  private set(state: CalculatorState | null): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

/** The plan of the calculator with the trader's current risk, fee and way out; null before the stop, the candles, or without ATR₅. */
export function calculatorPlan({ entry, sl, market }: CalculatorState, { riskUsdt, takerFeeBps, exitMode }: Pick<Settings, "riskUsdt" | "takerFeeBps"> & Partial<Pick<Settings, "exitMode">>): ManualPlan | null {
  if (sl === null || typeof market === "string") return null;
  return manualPlan({
    entry: entry.price, entryT: entry.t, sl, tickSize: entry.tickSize, spreadBps: entry.spreadBps, takerFeeBps, riskUsdt, exitMode,
    candles5m: market.candles5m, candles1m: market.candles1m ?? [], zones: market.zones ?? [],
  });
}

/** The plan as the chart draws it and lets its lines be dragged, like the one of a Trigger. */
export const calculatorRow = ({ id, entry }: CalculatorState, { plan }: ManualPlan): ChartPlan =>
  ({ id, symbol: entry.symbol, state: "trigger", plan, level: null, b: plan.anchorB, tp1At: null, manual: true });
