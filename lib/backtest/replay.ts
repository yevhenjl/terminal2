import { DEFAULTS } from "@/config/defaults";
import { HTF_MS } from "@/lib/levels/period";
import { htfLevels, type HtfLevels } from "@/lib/levels/zones";
import { pickSignals } from "@/lib/rating/rating-engine";
import type { RatingSignal } from "@/lib/rating/score";
import { BreakoutTracker, breakoutContext, breakoutInput, TF15_MS, type BreakoutContext, type BreakoutEvent } from "@/lib/screener/breakout";
import { impulseCondition, ImpulseTracker, ImpulseWindow, type ImpulseEvent, type ImpulseMode } from "@/lib/screener/impulse";
import { minutePath } from "@/lib/screener/minute-path";
import { inUniverse } from "@/lib/screener/universe";
import type { StructureBreak } from "@/lib/reversal/tracker";
import type { Candle } from "@/lib/types";
import type { HintReplay, RaisedHint } from "./hint-replay";
import { candleAt, type SymbolHistory } from "./history";
import { OiHistory } from "./oi-history";
import { BAR_MS } from "./params";
import type { ReversalReplay } from "./reversal-replay";
import { CandleSeries } from "./series";

const MIN_MS = 60_000;
const DAY_MIN = 1440;
const HISTORY_15M = DEFAULTS.warmup.limits["15m"];
const HISTORY_5M = DEFAULTS.warmup.limits["5m"];
const ZONES = DEFAULTS.levels.breakout;
const IMPULSE_FLOOR = DEFAULTS.impulse.minQuoteVol24h;
const OI_MIN = DEFAULTS.screener.breakout.oiChangeMin;
const OI_AGE_MIN = DEFAULTS.candidates.oiFallback.staleMin;

/** What a tracker reported, at the moment (UTC ms) it did. */
export type Replayed =
  | { kind: "impulse5m"; ts: number; event: ImpulseEvent }
  | { kind: "breakout15m"; ts: number; event: BreakoutEvent }
  | { kind: "hint"; ts: number; event: RaisedHint }
  /** A Reversal Setup reached «Триггер». */
  | { kind: "reversal"; ts: number; event: StructureBreak };

/** What the screener knows of a symbol at the open of a 5m candle, once what the open itself brought is taken in. */
export interface BarMoment {
  t: number;
  inUniverse: boolean;
  turnover: number;
  /** Closed 5m candles; null while there are fewer than the warm-up loads. */
  candles5m: readonly Candle[] | null;
  /** The Signal the rating takes d and s_setup from. */
  signal: RatingSignal | null;
  oiChangePct: (minutes: number) => number | null;
}

export interface ReplayOptions {
  impulse: boolean;
  breakout: boolean;
  impulseMode: ImpulseMode;
  /** Raises the rule Hints too; it needs the ΔOI of this very replay. */
  hints?: (oi: OiHistory) => HintReplay;
  /** Runs the Reversal Setups too; they begin with the Impulses of this replay, so it needs `impulse`. */
  reversal?: (oi: OiHistory) => ReversalReplay;
  onBar?: (bar: BarMoment) => void;
  /** Called at the start of every UTC day. */
  onDay?: (day: number) => void;
}

/**
 * Runs the live state machines of the Impulse and the Breakout over the 1m candles of one symbol (PRD §12.2). The screener
 * looks at the market once a second; here the price goes through every minute as `minutePath` says, and the volume of the
 * minute comes in with it, so the forming 15m candle grows as it does live. The rest is what the screener does: the
 * turnover floors over the last 24 hours, 200 closed 15m candles, ΔOI, the daily zones a minute after the UTC day opens.
 * The Reversal Setups and the rule Hints are looked at in the same points of the path.
 *
 * A minute that is missing breaks the price window of the Impulse: the move over a hole is not one of five minutes.
 */
export function replay(history: SymbolHistory, opts: ReplayOptions, emit: (event: Replayed) => void): void {
  const { symbol, minutes } = history;
  const { t: times, qv } = minutes;
  const count = times.length;
  if (count === 0) return;
  // a daily candle from before the first minute: not a new coin, its first days are missing
  const older = history.daily.length > 0 && history.daily[0].t < Math.floor(times[0] / HTF_MS["1d"]) * HTF_MS["1d"];
  const listedAt = times[0] > history.from && !older ? times[0] : undefined;
  const impulses = new ImpulseTracker();
  const breakouts = new BreakoutTracker();
  const candles = new CandleSeries(TF15_MS, HISTORY_15M);
  const candles5m = new CandleSeries(BAR_MS, HISTORY_5M);
  let breakoutCtx = null as { of: readonly Candle[]; ctx: BreakoutContext | null } | null;
  const daily = new DailyLevels(history.daily);
  const oi = new OiHistory(history.oi);
  const hints = opts.hints?.(oi) ?? null;
  const reversal = opts.reversal?.(oi) ?? null;

  let window = new ImpulseWindow();
  let price: number | null = null;
  let turnover = 0;
  let oldest = 0;
  // Between two points of the path the price stands still and nothing begins. Nor does anything end: every time limit of the
  // trackers is of whole minutes, so it falls on the second of a point again. But a Breakout's row goes on changing with the
  // projected volume, so an open one is stepped every second, as it is live
  let breakoutHeld = false;

  for (let i = 0; i < count; i++) {
    const t = times[i];
    if (i > 0) turnover += qv[i - 1];
    for (; times[oldest] < t - DAY_MIN * MIN_MS; oldest++) turnover -= qv[oldest];
    if (i > 0 && t !== times[i - 1] + MIN_MS) {
      window = new ImpulseWindow();
      price = null;
    }
    if (i === 0 || Math.floor(t / HTF_MS["1d"]) !== Math.floor(times[i - 1] / HTF_MS["1d"])) {
      opts.onDay?.(t);
      daily.open(t, minutes.o[i]);
    }

    const minute = candleAt(minutes, i);
    const path = minutePath(minute);
    candles.open(t);
    candles5m.open(t);
    hints?.open(i, candles5m.closed);
    reversal?.open(i, candles5m.closed);
    const scanned = turnover >= IMPULSE_FLOOR;
    const member = candles.warm() && inUniverse(turnover, listedAt, t);
    if (opts.breakout && member && breakoutCtx?.of !== candles.closed) breakoutCtx = { of: candles.closed, ctx: breakoutContext(candles.closed) };
    const ctx = opts.breakout && member ? breakoutCtx!.ctx : null;
    const oiChg3Pct = ctx && oi.changePct(t, OI_MIN, OI_AGE_MIN);
    const levels = ctx && daily.at(t);

    let high = -Infinity;
    let low = Infinity;
    for (let j = 0; j < path.length; j++) {
      const point = path[j];
      high = Math.max(high, point.price);
      low = Math.min(low, point.price);
      const part = j / (path.length - 1);
      const passed: Candle = {
        t, o: minute.o, h: high, l: low, c: point.price, v: minute.v * part, qv: minute.qv * part,
        takerBuyQv: minute.takerBuyQv * part, trades: Math.round(minute.trades * part), closed: false,
      };
      const forming = candles.forming(passed);
      if (opts.impulse) {
        const ts = t + point.sec * 1000;
        // the seconds left out had the price before this one
        if (price !== null) window.push(ts / 1000 - 1, price);
        window.push(ts / 1000, point.price);
        price = point.price;
        const metrics = scanned ? window.metrics(price) : null;
        for (const event of impulses.step(symbol, metrics && impulseCondition(metrics, opts.impulseMode), null, ts)) {
          emit({ kind: "impulse5m", ts, event });
        }
      }
      const until = opts.breakout ? (path[j + 1]?.sec ?? 60) : point.sec + 1;
      for (let sec = point.sec; sec < until; sec++) {
        if (opts.breakout && (breakoutHeld || (ctx && sec === point.sec))) {
          const ts = t + sec * 1000;
          const input = ctx && breakoutInput({ ctx, closed: candles.closed, forming, livePrice: point.price, oiChg3Pct, zones: levels?.zones ?? null, nowMs: ts });
          for (const event of breakouts.step(symbol, input, ts)) emit({ kind: "breakout15m", ts, event });
          breakoutHeld = breakouts.symbols().length > 0;
        }
        if (sec === 0 && opts.onBar && t % BAR_MS === 0) {
          opts.onBar({
            t, inUniverse: member, turnover, candles5m: candles5m.warm() ? candles5m.closed : null,
            signal: pickSignals(impulses.rows(), breakouts.rows()).get(symbol) ?? null,
            oiChangePct: (min) => oi.changePct(t, min, OI_AGE_MIN),
          });
        }
      }
      if (reversal) {
        const ts = t + point.sec * 1000;
        const step = { ts, minute: i, point: j, part: passed, forming: candles5m.forming(passed), followed: member, levels: () => daily.at(t) };
        for (const event of reversal.step({ ...step, impulse: impulses.rows()[0] ?? null })) emit({ kind: "reversal", ts, event });
      }
      if (hints) {
        const ts = t + point.sec * 1000;
        const step = { ts, minute: i, point: j, part: passed, forming: candles5m.forming(passed), inUniverse: member };
        for (const event of hints.step(step)) emit({ kind: "hint", ts, event });
      }
    }
    candles.add(minute);
    candles5m.add(minute);
    hints?.close(minute);
  }
}

/**
 * The daily zones, High and Low as the screener has them: built from the closed days and the open of the current one, `reloadDelaySec`
 * after the day opens; until then those of the day before.
 */
export class DailyLevels {
  private today: { day: number; open: number } | null = null;
  private before: { day: number; open: number } | null = null;
  private built: { day: number; levels: HtfLevels } | null = null;

  constructor(private readonly daily: readonly Candle[]) {}

  open(t: number, open: number): void {
    this.before = this.today;
    this.today = { day: Math.floor(t / HTF_MS["1d"]) * HTF_MS["1d"], open };
  }

  at(t: number): HtfLevels | null {
    if (this.daily.length === 0 || !this.today) return null;
    const current = t >= this.today.day + ZONES.reloadDelaySec * 1000 ? this.today : (this.before ?? this.today);
    if (this.built?.day !== current.day) {
      const { day, open } = current;
      const closed = this.daily.filter((c) => c.t < day).slice(1 - DEFAULTS.levels.historyBars["1d"]);
      const forming: Candle = { t: day, o: open, h: open, l: open, c: open, v: 0, qv: 0, takerBuyQv: 0, trades: 0, closed: false };
      this.built = { day, levels: htfLevels([...closed, forming], "1d", day) };
    }
    return this.built!.levels;
  }
}
