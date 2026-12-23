import { DEFAULTS } from "@/config/defaults";
import { oiPointsChangePct } from "@/lib/indicators/oi";
import { HTF_MS } from "@/lib/levels/period";
import { scoredZones, type ScoredZone } from "@/lib/levels/zones";
import { BreakoutTracker, breakoutContext, breakoutInput, TF15_MS, type BreakoutContext, type BreakoutEvent } from "@/lib/screener/breakout";
import { impulseCondition, ImpulseTracker, ImpulseWindow, type ImpulseEvent, type ImpulseMode } from "@/lib/screener/impulse";
import { minutePath } from "@/lib/screener/minute-path";
import { inUniverse } from "@/lib/screener/universe";
import type { Candle, OIPoint } from "@/lib/types";
import type { Minutes, SymbolHistory } from "./history";

const MIN_MS = 60_000;
const OI_PERIOD_MS = 5 * MIN_MS;
const DAY_MIN = 1440;
const HISTORY_15M = DEFAULTS.warmup.limits["15m"];
const ZONES = DEFAULTS.levels.breakout;
const IMPULSE_FLOOR = DEFAULTS.impulse.minQuoteVol24h;
const OI_MIN = DEFAULTS.screener.breakout.oiChangeMin;

/** What a tracker reported, at the moment (UTC ms) it did. */
export type Replayed =
  | { kind: "impulse5m"; ts: number; event: ImpulseEvent }
  | { kind: "breakout15m"; ts: number; event: BreakoutEvent };

export interface ReplayOptions {
  impulse: boolean;
  breakout: boolean;
  impulseMode: ImpulseMode;
  /** Called at the start of every UTC day. */
  onDay?: (day: number) => void;
}

/**
 * Runs the live state machines of the Impulse and the Breakout over the 1m candles of one symbol (PRD §12.2). The screener
 * looks at the market once a second; here the price goes through every minute as `minutePath` says, and the volume of the
 * minute comes in with it, so the forming 15m candle grows as it does live. The rest is what the screener does: the
 * turnover floors over the last 24 hours, 200 closed 15m candles, ΔOI, the daily zones a minute after the UTC day opens.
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
  const candles = new Candles15m();
  const zones = new DailyZones(history.daily);
  const oi = new OiChange(history.oi);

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
      zones.open(t, minutes.o[i]);
    }

    const minute = candleAt(minutes, i);
    const path = minutePath(minute);
    candles.open(t);
    const scanned = turnover >= IMPULSE_FLOOR;
    const ctx = opts.breakout && candles.warm() && inUniverse(turnover, listedAt, t) ? candles.context() : null;
    const oiChg3Pct = ctx && oi.at(t);
    const dailyZones = ctx && zones.at(t);

    let high = -Infinity;
    let low = Infinity;
    for (let j = 0; j < path.length; j++) {
      const point = path[j];
      high = Math.max(high, point.price);
      low = Math.min(low, point.price);
      const part = j / (path.length - 1);
      const forming = candles.forming({
        t, o: minute.o, h: high, l: low, c: point.price, v: minute.v * part, qv: minute.qv * part,
        takerBuyQv: minute.takerBuyQv * part, trades: Math.round(minute.trades * part), closed: false,
      });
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
      const until = opts.breakout ? (path[j + 1]?.sec ?? 60) : 0;
      for (let sec = point.sec; sec < until; sec++) {
        if (breakoutHeld || (ctx && sec === point.sec)) {
          const ts = t + sec * 1000;
          const input = ctx && breakoutInput({ ctx, closed: candles.closed, forming, livePrice: point.price, oiChg3Pct, zones: dailyZones, nowMs: ts });
          for (const event of breakouts.step(symbol, input, ts)) emit({ kind: "breakout15m", ts, event });
          breakoutHeld = breakouts.symbols().length > 0;
        }
      }
    }
    candles.add(minute);
  }
}

const candleAt = (m: Minutes, i: number): Candle => ({
  t: m.t[i], o: m.o[i], h: m.h[i], l: m.l[i], c: m.c[i], v: m.v[i], qv: m.qv[i], takerBuyQv: m.takerBuyQv[i], trades: m.trades[i], closed: true,
});

/** `later` put onto `base`: one candle of both. */
export const joined = (base: Candle | null, later: Candle, t: number, closed: boolean): Candle =>
  base === null
    ? { ...later, t, closed }
    : {
      t, o: base.o, h: Math.max(base.h, later.h), l: Math.min(base.l, later.l), c: later.c, v: base.v + later.v, qv: base.qv + later.qv,
      takerBuyQv: base.takerBuyQv + later.takerBuyQv, trades: base.trades + later.trades, closed,
    };

/** The closed 15m candles the screener would hold, and the forming one, from the minutes. */
class Candles15m {
  closed: Candle[] = [];
  private current: Candle | null = null;
  private start = 0;
  private ctx: BreakoutContext | null = null;

  /** A minute opens: the candle before it closes when the minute belongs to the next one. */
  open(minuteT: number): void {
    const start = Math.floor(minuteT / TF15_MS) * TF15_MS;
    if (start === this.start) return;
    if (this.current) {
      this.closed = [...this.closed.slice(1 - HISTORY_15M), { ...this.current, closed: true }];
      this.ctx = null;
    }
    this.start = start;
    this.current = null;
  }

  add(minute: Candle): void {
    this.current = joined(this.current, minute, this.start, false);
  }

  /** The forming candle with the part of the minute that has passed. */
  forming(part: Candle): Candle {
    return joined(this.current, part, this.start, false);
  }

  warm(): boolean {
    return this.closed.length >= HISTORY_15M;
  }

  context(): BreakoutContext | null {
    return (this.ctx ??= breakoutContext(this.closed));
  }
}

/**
 * The daily zones as the screener has them: built from the closed days and the open of the current one, `reloadDelaySec`
 * after the day opens; until then those of the day before.
 */
export class DailyZones {
  private today: { day: number; open: number } | null = null;
  private before: { day: number; open: number } | null = null;
  private built: { day: number; zones: ScoredZone[] } | null = null;

  constructor(private readonly daily: readonly Candle[]) {}

  open(t: number, open: number): void {
    this.before = this.today;
    this.today = { day: Math.floor(t / HTF_MS["1d"]) * HTF_MS["1d"], open };
  }

  at(t: number): ScoredZone[] | null {
    if (this.daily.length === 0 || !this.today) return null;
    const current = t >= this.today.day + ZONES.reloadDelaySec * 1000 ? this.today : (this.before ?? this.today);
    if (this.built?.day !== current.day) {
      const { day, open } = current;
      const closed = this.daily.filter((c) => c.t < day).slice(1 - DEFAULTS.levels.historyBars["1d"]);
      const forming: Candle = { t: day, o: open, h: open, l: open, c: open, v: 0, qv: 0, takerBuyQv: 0, trades: 0, closed: false };
      this.built = { day, zones: scoredZones([...closed, forming], "1d", day) };
    }
    return this.built!.zones;
  }
}

/** ΔOI over the 45 minutes of the Breakout Strength, from the points that were out by then. */
class OiChange {
  private next = 0;

  constructor(private readonly points: readonly OIPoint[]) {}

  /** `t` must not go back. */
  at(t: number): number | null {
    while (this.next < this.points.length && this.points[this.next].t + OI_PERIOD_MS <= t) this.next++;
    const known = this.points.slice(Math.max(0, this.next - OI_MIN / 5 - 1), this.next);
    return oiPointsChangePct(known, OI_MIN, { periodMs: OI_PERIOD_MS, nowMs: t, maxAgeMin: DEFAULTS.candidates.oiFallback.staleMin });
  }
}
