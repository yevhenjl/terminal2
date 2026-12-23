import { DEFAULTS } from "@/config/defaults";
import { atrWilder, clamp01, ema, rvol, squeeze } from "@/lib/indicators/core";
import { zoneBreakoutAdjustment, type ScoredZone } from "@/lib/levels/zones";
import type { BreakoutState, Candle, Side, Signal } from "@/lib/types";
import type { BreakoutRow } from "./events";

const CFG = DEFAULTS.screener.breakout;
export const TF15_MS = 15 * 60_000;

/**
 * What the closed 15m candles say about the levels (PRD §10.3), computed once per closed candle. N = the last
 * `lookback` closed candles; the forming candle is never part of it.
 */
export interface BreakoutContext {
  /** Open time of the newest closed candle the context is built from. */
  t: number;
  /** H_N and L_N. */
  high: number;
  low: number;
  /** ATR₁₄ (Wilder) at the newest closed candle. */
  atr: number;
  /** T↑ / T↓: candles of the N whose high (low) is within 0.25·ATR of H_N (L_N). */
  touchesUp: number;
  touchesDown: number;
  /** 1 − PercentRank₁₀₀(BBW₂₀); null without enough history. */
  squeeze: number | null;
  /** (H_N − L_N) / ATR ≤ 6 or Squeeze ≥ 0.75. */
  consolidation: boolean;
  /** EMA50 of the closes; null without enough history. */
  ema50: number | null;
  /** Quote volumes of the closed candles, oldest first (the RVOL average reads the last 20). */
  volumes: number[];
}

/** The context of the closed candles, or null when there are too few for H_N and ATR. */
export function breakoutContext(closed: readonly Candle[]): BreakoutContext | null {
  const n = CFG.lookback;
  if (closed.length < Math.max(n, CFG.atrPeriod)) return null;
  const atr = atrWilder(closed, CFG.atrPeriod).at(-1);
  if (atr === null || atr === undefined || !(atr > 0)) return null;
  const window = closed.slice(-n);
  let high = -Infinity;
  let low = Infinity;
  for (const k of window) {
    if (k.h > high) high = k.h;
    if (k.l < low) low = k.l;
  }
  const near = CFG.touchAtr * atr;
  const touchesUp = window.filter((k) => high - k.h <= near).length;
  const touchesDown = window.filter((k) => k.l - low <= near).length;
  const closes = closed.map((k) => k.c);
  const sq = squeeze(closes, CFG.bbwPeriod, CFG.squeezeRankPeriod).at(-1) ?? null;
  const ema50 = ema(closes, CFG.trendEmaPeriod).at(-1) ?? null;
  const consolidation = (high - low) / atr <= CFG.consolidation.rangeAtr || (sq !== null && sq >= CFG.consolidation.squeezeMin);
  return { t: closed.at(-1)!.t, high, low, atr, touchesUp, touchesDown, squeeze: sq, consolidation, ema50, volumes: closed.map((k) => k.qv) };
}

/** RVOL of a candle against the 20 closed candles before it; the forming one is projected to its close (PRD §8). */
export function candleRvol(candle: Candle, previousVolumes: readonly number[], nowMs: number, tfMs = TF15_MS): number | null {
  const elapsed = candle.closed ? tfMs : Math.max(0, nowMs - candle.t);
  return rvol(candle.qv, elapsed, tfMs, previousVolumes, CFG.rvolPeriod);
}

export interface StrengthInput {
  rvol: number | null;
  squeeze: number | null;
  touches: number;
  /** ΔOI over 3 candles of 15m (45 min), percent; null = unknown. */
  oiChg3Pct: number | null;
  /** Taker share in the direction of the break (buys for long, sells for short), 0…1. */
  takerShare: number;
  trend: boolean;
}

/**
 * Breakout Strength 0…100 (PRD §10.3):
 * 30·c((RVOL−1)/2) + 20·Squeeze + 15·c(T/4) + 15·c(ΔOI₃%/3) + 10·c((share−0.5)/0.15) + 10·[trend].
 * A term whose data is unknown (RVOL, Squeeze, OI) is left out and the others are scaled back to 100, like the
 * scalp rating does (PRD §10.6): a zero for «unknown» would rank the symbol below its peers.
 */
export function breakoutStrength(input: StrengthInput): number {
  const w = CFG.strength;
  const k = CFG.strengthScale;
  const terms: [number, number | null][] = [
    [w.rvol, input.rvol === null ? null : clamp01((input.rvol - 1) / k.rvolMinus1)],
    [w.squeeze, input.squeeze === null ? null : clamp01(input.squeeze)],
    [w.touches, clamp01(input.touches / k.touches)],
    [w.oi, input.oiChg3Pct === null ? null : clamp01(input.oiChg3Pct / k.oiPct)],
    [w.taker, clamp01((input.takerShare - 0.5) / k.takerShare)],
    [w.trend, input.trend ? 1 : 0],
  ];
  let sum = 0;
  let weights = 0;
  for (const [weight, value] of terms) {
    if (value === null) continue;
    sum += weight * value;
    weights += weight;
  }
  return weights === 0 ? 0 : Math.round((sum * 100) / weights);
}

/** One second of one symbol, as the tracker needs it. */
export interface BreakoutInput {
  /** Context of the closed candles before the forming one. */
  ctx: BreakoutContext;
  /** The forming 15m candle (null right after a close, before the first update of the next one). */
  forming: Candle | null;
  /** Current price. */
  price: number;
  /** RVOL of the forming candle (projected). */
  rvol: number | null;
  /** The candle that closed most recently, with its own RVOL; the tracker looks at each one once. */
  lastClosed: { candle: Candle; rvol: number | null } | null;
  /** ΔOI 45 min in percent, null = unknown. */
  oiChg3Pct: number | null;
  /** HTF Zones of the symbol with their strength (PRD §5 Layer 2), null / absent while not loaded. */
  zones?: readonly ScoredZone[] | null;
}

/**
 * The input of one second from the 15m candles of a symbol: `ctx` is the context of `closed`, the price is the forming
 * candle's close, or `livePrice` until that candle's first update. Null without a price. Shared by the screener and the
 * backtest.
 */
export function breakoutInput({ ctx, closed, forming, livePrice, oiChg3Pct, zones, nowMs }: {
  ctx: BreakoutContext;
  closed: readonly Candle[];
  forming: Candle | null;
  livePrice: number | null;
  oiChg3Pct: number | null;
  zones: readonly ScoredZone[] | null;
  nowMs: number;
}): BreakoutInput | null {
  const live = forming && forming.t > ctx.t ? forming : null;
  const price = live ? live.c : livePrice;
  if (price === null) return null;
  const n = CFG.rvolPeriod;
  const last = closed.at(-1)!;
  return {
    ctx, forming: live, price, oiChg3Pct, zones,
    rvol: live && candleRvol(live, ctx.volumes.slice(-n), nowMs),
    lastClosed: { candle: last, rvol: candleRvol(last, closed.slice(-n - 1, -1).map((c) => c.qv), nowMs) },
  };
}

/** What the tracker reports for the journal and the stream (same shape as the Impulse's). */
export type BreakoutEvent =
  | { type: "raised"; row: BreakoutRow; signal: Signal; memo: BreakoutMemo }
  | { type: "state"; row: BreakoutRow; signal: Signal; memo: BreakoutMemo }
  | { type: "expired"; row: BreakoutRow };

/**
 * What the state machine needs beyond the row to carry a Signal over a server restart; journaled with every
 * `raised` / `state` line, so a restart takes the open Signals back instead of raising them again.
 */
export interface BreakoutMemo {
  atr: number;
  breakCandleT: number | null;
  confirmedAt: number | null;
  confirmRvol: number | null;
  failedAt: number | null;
  seenClosedT: number;
}

interface Entry {
  row: BreakoutRow;
  /** Level and ATR frozen when the break started; before that they follow the context. */
  atr: number;
  /** Open time of the candle in which the break started. */
  breakCandleT: number | null;
  /** Close time of the candle that confirmed it (= open of the next candle). */
  confirmedAt: number | null;
  /** When the «Готовится» condition stopped holding (grace period), or null. */
  lapsedAt: number | null;
  failedAt: number | null;
  /** RVOL of the candle that confirmed the break: shown while «Подтверждён». */
  confirmRvol: number | null;
  /** Newest closed candle already looked at. */
  seenClosedT: number;
  /** A Signal taken back from the journal after a restart is kept until then while its symbol warms up. */
  restoredUntil: number | null;
}

const round = (x: number, d: number) => {
  const f = 10 ** d;
  return Math.round(x * f) / f;
};
const memoOf = (e: Entry): BreakoutMemo => ({
  atr: e.atr, breakCandleT: e.breakCandleT, confirmedAt: e.confirmedAt, confirmRvol: e.confirmRvol, failedAt: e.failedAt, seenClosedT: e.seenClosedT,
});
const keyOf = (symbol: string, side: Side) => `${symbol}:${side}`;
const SIDES: readonly Side[] = ["long", "short"];

/**
 * The Breakout state machine (PRD §10.3), long and short separately, one row per symbol and side:
 * - «Готовится» (preparing): price below H_N by at most 0.3·ATR, consolidation, T↑ ≥ 2;
 * - «Пробой» (breaking): price > H_N + 0.1·ATR and RVOL ≥ 1.5; the level and ATR freeze here;
 * - «Подтверждён» (confirmed): a 15m candle closed above the level with RVOL ≥ 1.5; held 2 candles (30 min);
 * - «Ложный пробой» (failed): price back below level − 0.25·ATR within 2 candles of the break; shown 5 min.
 * Short is the mirror (L_N, sells). One Signal id runs through the whole life of a row. After a row ends,
 * the same side of the symbol waits for the next 15m candle before it can start again.
 * Pure state: time comes in as `nowMs`.
 */
export class BreakoutTracker {
  private readonly entries = new Map<string, Entry>();
  /** symbol:side → open time of the candle in which it may start again. */
  private readonly blockedUntil = new Map<string, number>();

  /**
   * Takes back the Signals that were open when the server stopped (from the journal): same id, state and level,
   * no new `raised`. A restored row whose symbol is not warm within `waitMs` ends like any other.
   */
  restore(items: readonly { row: BreakoutRow; memo: BreakoutMemo }[], nowMs: number, waitMs: number): void {
    for (const { row, memo } of items) {
      if (row.state === "expired") continue;
      const key = keyOf(row.symbol, row.side);
      if (this.entries.has(key)) continue;
      this.entries.set(key, { row, ...memo, lapsedAt: null, restoredUntil: nowMs + waitMs });
    }
  }

  rows(): BreakoutRow[] {
    return [...this.entries.values()].map((e) => e.row);
  }

  symbols(): string[] {
    return [...new Set([...this.entries.values()].map((e) => e.row.symbol))];
  }

  /** One second of one symbol; `input` null = the symbol is no longer scanned (left the Universe): rows end. */
  step(symbol: string, input: BreakoutInput | null, nowMs: number): BreakoutEvent[] {
    const events: BreakoutEvent[] = [];
    for (const side of SIDES) events.push(...this.stepSide(symbol, side, input, nowMs));
    return events;
  }

  private stepSide(symbol: string, side: Side, input: BreakoutInput | null, nowMs: number): BreakoutEvent[] {
    const key = keyOf(symbol, side);
    const entry = this.entries.get(key);
    if (!input) {
      if (!entry) return [];
      if (entry.restoredUntil !== null && nowMs < entry.restoredUntil) return []; // still warming up after a restart
      this.end(key, Math.floor(nowMs / TF15_MS) * TF15_MS);
      return [{ type: "expired", row: { ...entry.row, state: "expired" } }];
    }
    const s = side === "long" ? 1 : -1;
    const { ctx, price } = input;
    const formingT = input.forming?.t ?? ctx.t + TF15_MS;

    if (!entry) {
      if ((this.blockedUntil.get(key) ?? -Infinity) > formingT) return [];
      this.blockedUntil.delete(key);
      const level = side === "long" ? ctx.high : ctx.low;
      const excess = s * (price - level);
      const breaking = excess > CFG.breakAtr * ctx.atr && (input.rvol ?? 0) >= CFG.confirmRvol;
      const preparing = !breaking && this.preparing(side, ctx, price);
      if (!breaking && !preparing) return [];
      const state: BreakoutState = breaking ? "breaking" : "preparing";
      const fresh: Entry = {
        row: this.makeRow(symbol, side, state, level, ctx.atr, input, nowMs, `breakout15m-${symbol}-${side}-${nowMs}`, nowMs),
        atr: ctx.atr,
        breakCandleT: breaking ? formingT : null,
        confirmedAt: null,
        lapsedAt: null,
        failedAt: null,
        confirmRvol: null,
        seenClosedT: ctx.t,
        restoredUntil: null,
      };
      if (breaking) fresh.row.overheated = this.overheated(input.forming, ctx.atr);
      this.entries.set(key, fresh);
      return [{ type: "raised", row: fresh.row, signal: this.signalOf(fresh.row, nowMs), memo: memoOf(fresh) }];
    }

    entry.restoredUntil = null;
    const prev = entry.row.state;
    let level = entry.row.level;
    let atr = entry.atr;
    let state = prev as BreakoutState;
    let rvolShown = input.rvol;
    const closed = input.lastClosed && input.lastClosed.candle.t > entry.seenClosedT ? input.lastClosed : null;
    if (input.lastClosed) entry.seenClosedT = Math.max(entry.seenClosedT, input.lastClosed.candle.t);

    if (state === "failed") {
      if (nowMs - (entry.failedAt ?? nowMs) >= CFG.failedShowMin * 60_000) return this.finish(key, entry, formingT);
    } else if (state === "preparing") {
      level = side === "long" ? ctx.high : ctx.low;
      atr = ctx.atr;
      const excess = s * (price - level);
      if (excess > CFG.breakAtr * atr && (input.rvol ?? 0) >= CFG.confirmRvol) {
        state = "breaking";
        entry.breakCandleT = formingT;
        entry.lapsedAt = null;
        entry.row = { ...entry.row, overheated: this.overheated(input.forming, atr) };
      } else if (this.preparing(side, ctx, price)) {
        entry.lapsedAt = null;
      } else {
        entry.lapsedAt ??= nowMs;
        if (nowMs - entry.lapsedAt >= CFG.preparingGraceSec * 1000) return this.finish(key, entry, formingT);
      }
    } else {
      // breaking or confirmed: the level and ATR are frozen
      const breakT = entry.breakCandleT ?? formingT;
      const windowEnd = breakT + CFG.failWithinBars * TF15_MS;
      if (state === "breaking" && closed && closed.candle.t >= breakT && closed.candle.t < windowEnd && s * (closed.candle.c - level) > 0 && (closed.rvol ?? 0) >= CFG.confirmRvol) {
        state = "confirmed";
        entry.confirmedAt = closed.candle.t + TF15_MS;
        entry.row = { ...entry.row, overheated: entry.row.overheated || this.overheated(closed.candle, atr) };
      }
      if (state === "confirmed" && prev === "breaking") entry.confirmRvol = closed?.rvol ?? null;
      if (state === "confirmed") rvolShown = entry.confirmRvol; // the confirming candle's RVOL stays on the row
      // windows count in candle time: the close of a candle arrives some hundreds of ms after the boundary, and
      // a tick in between must not end a break that this very close would confirm
      if (s * (price - level) < -CFG.falseAtr * atr && formingT < windowEnd) {
        state = "failed";
        entry.failedAt = nowMs;
      } else if (state === "breaking" && formingT >= windowEnd) {
        return this.finish(key, entry, formingT); // never confirmed within 2 candles: the break fizzled
      } else if (state === "confirmed" && formingT >= (entry.confirmedAt ?? formingT) + CFG.confirmedHoldBars * TF15_MS) {
        return this.finish(key, entry, formingT);
      }
    }

    entry.atr = atr;
    const stateSince = state === prev ? entry.row.stateSince : nowMs;
    entry.row = this.makeRow(symbol, side, state, level, atr, { ...input, rvol: rvolShown }, entry.row.since, entry.row.id, stateSince, entry.row.overheated);
    if (state === prev) return [];
    return [{ type: "state", row: entry.row, signal: this.signalOf(entry.row, nowMs), memo: memoOf(entry) }];
  }

  private preparing(side: Side, ctx: BreakoutContext, price: number): boolean {
    const level = side === "long" ? ctx.high : ctx.low;
    const gap = side === "long" ? level - price : price - level;
    const touches = side === "long" ? ctx.touchesUp : ctx.touchesDown;
    return gap > 0 && gap <= CFG.nearAtr * ctx.atr && ctx.consolidation && touches >= CFG.minTouches;
  }

  private overheated(candle: Candle | null, atr: number): boolean {
    return candle !== null && Math.abs(candle.c - candle.o) > CFG.overheatBodyAtr * atr;
  }

  private finish(key: string, entry: Entry, formingT: number): BreakoutEvent[] {
    this.end(key, formingT);
    return [{ type: "expired", row: { ...entry.row, state: "expired" } }];
  }

  /** Ends a row; the same side starts again only in the candle after `formingT`. */
  private end(key: string, formingT: number): void {
    this.entries.delete(key);
    this.blockedUntil.set(key, formingT + TF15_MS);
    for (const [k, until] of this.blockedUntil) if (until < formingT) this.blockedUntil.delete(k);
  }

  private makeRow(
    symbol: string, side: Side, state: BreakoutState, level: number, atr: number, input: BreakoutInput,
    since: number, id: string, stateSince: number, overheated = false,
  ): BreakoutRow {
    const s = side === "long" ? 1 : -1;
    const { ctx, price, forming } = input;
    const buyShare = forming && forming.qv > 0 ? forming.takerBuyQv / forming.qv : 0.5;
    const strength = breakoutStrength({
      rvol: input.rvol,
      squeeze: ctx.squeeze,
      touches: side === "long" ? ctx.touchesUp : ctx.touchesDown,
      oiChg3Pct: input.oiChg3Pct,
      takerShare: side === "long" ? buyShare : 1 - buyShare,
      trend: ctx.ema50 !== null && s * (price - ctx.ema50) > 0,
    }) + (input.zones ? zoneBreakoutAdjustment({ zones: input.zones, side, level, price, atr15: atr }) : 0);
    return {
      id, symbol, side, state, level, price,
      distPct: round((s * (price - level) / level) * 100, 2),
      distAtr: round((s * (price - level)) / atr, 2),
      rvol: input.rvol === null ? null : round(input.rvol, 2),
      oiChg3Pct: input.oiChg3Pct === null ? null : round(input.oiChg3Pct, 2),
      strength: Math.min(100, Math.max(0, strength)), overheated, since, stateSince,
    };
  }

  private signalOf(row: BreakoutRow, nowMs: number): Signal {
    return { id: row.id, ts: nowMs, symbol: row.symbol, kind: "breakout15m", side: row.side, state: row.state as BreakoutState, level: row.level, strength: row.strength, ...(row.rvol !== null && { rvol: row.rvol }) };
  }
}
