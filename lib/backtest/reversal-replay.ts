import { DEFAULTS } from "@/config/defaults";
import { zigzag, type ZigZag } from "@/lib/fib/zigzag";
import type { HtfLevels } from "@/lib/levels/zones";
import type { ReversalWeights } from "@/lib/reversal/exhaustion";
import { atr5, type ImpulseAt } from "@/lib/reversal/leg";
import { ReversalTracker, type ReversalInput, type StructureBreak } from "@/lib/reversal/tracker";
import type { Candle } from "@/lib/types";
import type { Benchmark } from "./benchmark";
import { tickOf } from "./hint-replay";
import { candleAt, type SymbolHistory } from "./history";
import type { OiHistory } from "./oi-history";
import { BAR_MS } from "./params";

const CFG = DEFAULTS.reversal;
const MIN_MS = 60_000;
const BENCHMARK = DEFAULTS.rating.benchmark;
const OI_PERIOD_MIN = BAR_MS / MIN_MS;
const OI_AGE_MIN = DEFAULTS.candidates.oiFallback.staleMin;
const HISTORY_1M = DEFAULTS.vwap.oneMinuteBars;
/** Live the 1m candles come about this long after «Истощение» began: soon enough for the close it began at. */
const LOAD_MS = 2000;
/** 5m candles that A and B of a leg young enough for a Setup lie in, the forming one apart. */
const LEG_BARS = CFG.leg.maxBars + CFG.leg.freshMin / (BAR_MS / MIN_MS);

export interface ReversalStepInput {
  ts: number;
  /** Index of the minute, and the point of its path. */
  minute: number;
  point: number;
  /** The minute as far as it has passed, and the 5m candle with it. */
  part: Candle;
  forming: Candle;
  /** The coin is in the Universe: here every such coin counts as one on the trader's chart. */
  followed: boolean;
  impulse: ImpulseAt | null;
  levels: () => HtfLevels | null;
}

export interface ReversalReplayOptions {
  weights: ReversalWeights;
  takerFeeBps: number;
  /** Every structure break of a Setup, whatever E was, for the deciles and the search over the weights. */
  onBreak?: (found: StructureBreak) => void;
}

const NO_LIQUIDATIONS = { long: 0, short: 0 };

/**
 * The live state machine of the Reversal Setups (PRD §10.7) over the history of one symbol, in the points of the path that
 * `replay` goes through. The 1m candles come with «Истощение» as they do live, but always: there is no cap of streams here.
 * Unknown, as live without data: funding and the spread. Liquidations are not in the archive either, but the terminal always
 * watches them, so here nobody is liquidated: left out, their weight would go to the others and E ≥ 60 would be an easier
 * bar than the live one.
 */
export class ReversalReplay {
  private readonly tracker = new ReversalTracker();
  private readonly watcher: ReversalTracker | null;
  private readonly tickSize: string;
  private closed: readonly Candle[] = [];
  private atr: number | null = null;
  private zigzag: ZigZag = { pivots: [], pending: null };
  /** High and Low of the closed candles that a leg may still lie in. */
  private range = { h: -Infinity, l: Infinity };
  /** When the Setup last needed the 1m candles. */
  private neededAt = -Infinity;
  private minutes: { upTo: number; candles: Candle[] } | null = null;

  constructor(
    private readonly history: SymbolHistory, private readonly oi: OiHistory, private readonly bench: Benchmark | null,
    private readonly opts: ReversalReplayOptions,
  ) {
    this.watcher = opts.onBreak ? new ReversalTracker(opts.onBreak) : null;
    this.tickSize = String(tickOf(history.minutes));
  }

  /** A minute opens. `closed`: the closed 5m candles, a new array with every close. */
  open(_: number, closed: readonly Candle[]): void {
    if (closed === this.closed) return;
    this.closed = closed;
    this.atr = atr5(closed);
    this.zigzag = zigzag(closed, DEFAULTS.fib.zigzag);
    this.range = { h: -Infinity, l: Infinity };
    for (const { h, l } of closed.slice(-LEG_BARS)) {
      this.range.h = Math.max(this.range.h, h);
      this.range.l = Math.min(this.range.l, l);
    }
  }

  /** The Trigger of this point of the path, if there is one. */
  step(x: ReversalStepInput): StructureBreak[] {
    const { symbol } = this.history;
    const found: StructureBreak[] = [];
    const [open, watched] = [this.tracker.row(symbol) !== null, !!this.watcher && this.watcher.row(symbol) !== null];
    // nothing begins without a strong move, and without a Setup there is nothing else to look at; a leg that had its Setup
    // is forgotten at the opens of the 5m candles
    if (!open && !watched && !this.mayBegin(x) && !(x.point === 0 && x.part.t % BAR_MS === 0)) return found;

    const input = this.input(x);
    // it asks for closes only, and those are judged in the first second of the next minute
    if (this.watcher && x.point === 0) this.watcher.step(symbol, { ...input, ...this.oneMinute(x) }, x.followed, x.ts);

    const advance = (ts: number) => {
      const live = ts - this.neededAt <= CFG.onDemand.keepSec * 1000;
      for (const change of this.tracker.step(symbol, live ? { ...input, ...this.oneMinute(x) } : input, x.followed, ts)) {
        const { row } = change;
        if (change.type === "state" && row.state === "trigger" && row.plan) found.push({ ...row, plan: row.plan });
      }
      const state = this.tracker.row(symbol)?.state;
      if (state === "exhaustion" || state === "trigger") this.neededAt = ts;
      return live;
    };
    if (!advance(x.ts) && this.neededAt === x.ts) advance(x.ts + LOAD_MS);
    return found;
  }

  private mayBegin({ impulse, forming }: ReversalStepInput): boolean {
    if (impulse) return true;
    return this.atr !== null && Math.max(this.range.h, forming.h) - Math.min(this.range.l, forming.l) >= CFG.leg.minAtr * this.atr;
  }

  private input({ part, forming, point, impulse, levels }: ReversalStepInput): ReversalInput {
    return {
      closed5m: this.closed, known: { atr: this.atr, zigzag: this.zigzag }, forming5m: forming, price: part.c, impulse, oneMinute: "none", candles1m: null, levels: levels(),
      liquidations: NO_LIQUIDATIONS, cascadeUsdt: null, funding8hPct: null,
      btcChg15mPct: this.history.symbol === BENCHMARK ? null : (this.bench?.changePct(part.t, point, CFG.btc.minutes) ?? null),
      // whole 5-minute points only, as from the live fallback
      oiChangeSince: (from) => this.oi.changePct(part.t, Math.max(1, Math.round((part.t - from) / BAR_MS)) * OI_PERIOD_MIN, OI_AGE_MIN),
      spreadBps: null, tickSize: this.tickSize, riskUsdt: DEFAULTS.risk.usdt, takerFeeBps: this.opts.takerFeeBps, weights: this.opts.weights,
    };
  }

  private oneMinute({ minute, part }: ReversalStepInput): Pick<ReversalInput, "oneMinute" | "candles1m"> {
    if (this.minutes?.upTo !== minute) {
      const from = Math.max(0, minute - HISTORY_1M);
      const candles = this.minutes?.upTo === minute - 1 ? this.minutes.candles.slice(minute - 1 >= HISTORY_1M ? 1 : 0) : [];
      for (let i = from + candles.length; i < minute; i++) candles.push(candleAt(this.history.minutes, i));
      this.minutes = { upTo: minute, candles };
    }
    return { oneMinute: "ok", candles1m: { closed: this.minutes.candles, forming: part } };
  }
}
