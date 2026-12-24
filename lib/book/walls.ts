import { DEFAULTS } from "@/config/defaults";
import { atrWilder } from "@/lib/indicators/core";
import type { BookBin, Candle } from "@/lib/types";

const CFG = DEFAULTS.book.wall;

export type WallSide = "bid" | "ask";

/** A bin that passes the size rules of PRD §6 «Поиск плотностей» (1 and 2) in this frame. */
export interface WallCandidate {
  side: WallSide;
  /** Bin edges and middle, chart units. */
  from: number;
  to: number;
  price: number;
  usdt: number;
  /** Robust z-score of the bin among the non-zero bins of its side (Infinity when MAD is 0 and the bin is above the median). */
  z: number;
}

/**
 * A Wall of PRD §6 / GLOSSARY: a candidate with its first-seen time. `confirmed` once it has held 30 s
 * («живучесть»); until then the strip draws it dashed as «новая».
 */
export interface Wall extends WallCandidate {
  /** Book time (exchange ms) when the bin first passed the size rules. */
  firstSeen: number;
  ageSec: number;
  confirmed: boolean;
  /** Distance from mid, % of mid (always ≥ 0: bids below, asks above). */
  distPct: number;
  /** The same distance in ATR(14) of the chart's timeframe; null without an ATR. */
  distAtr: number | null;
  /** «Время на поглощение»: USDT ÷ average 1m turnover over the last hour, seconds; null without turnover. */
  absorbSec: number | null;
  /** How many times a Wall was pulled at its level over the last `repeat.windowMin` minutes (`PullHistory`). */
  pulls: number;
}

/** A confirmed Wall that vanished while price was more than 0.1% away: pulled, not filled (possible spoofing). */
export interface PulledWall {
  side: WallSide;
  price: number;
  usdt: number;
  /** Book time it was found gone. */
  at: number;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** `z = (x − median) / (1.4826 · MAD)`; with MAD 0 any value above the median is an outlier (Infinity). */
export function robustZ(x: number, med: number, mad: number): number {
  if (mad > 0) return (x - med) / (1.4826 * mad);
  return x > med ? Infinity : 0;
}

export interface FindWallsInput {
  /** Bins of the book, lowest price first, over at least ±`rangePct` of mid (non-empty bins only). */
  bins: readonly BookBin[];
  mid: number;
  /**
   * The farthest known bid and ask over the books of the source, chart units: the window of rule 1 does not reach
   * past them (null: no bound).
   */
  coverage?: { bid: number | null; ask: number | null };
  /**
   * «Сумма»: where every book of the source still has levels (the nearest coverage edges). Inside it a bin holds both
   * books, past it only Bybit's, so the median, the MAD and the depth floor are taken there while it holds at least
   * 20 non-zero bins of the side; otherwise over the whole window.
   */
  common?: { bid: number | null; ask: number | null };
}

/**
 * Rules 1 and 2 of PRD §6 «Поиск плотностей» on one frame, per side:
 * 1. robust z-score ≥ 4 among the non-zero bins of the side within ±3% of mid (and inside the coverage); fewer than
 *    20 such bins, no Walls on that side;
 * 2. N_b ≥ max(25 000 USDT, 5 × median non-zero bin of the side within ±1%).
 * Rule 3 (30 s) is the `WallTracker`'s.
 */
export function findWalls({ bins, mid, coverage, common }: FindWallsInput): WallCandidate[] {
  if (!(mid > 0)) return [];
  const out: WallCandidate[] = [];
  for (const side of ["bid", "ask"] as const) {
    const bound = side === "bid" ? coverage?.bid ?? null : coverage?.ask ?? null;
    let lo = mid * (1 - DEFAULTS.book.rangePct / 100);
    let hi = mid * (1 + DEFAULTS.book.rangePct / 100);
    if (bound !== null) {
      if (side === "bid") lo = Math.max(lo, bound);
      else hi = Math.min(hi, bound);
    }
    const near = { lo: mid * (1 - CFG.medianBandPct / 100), hi: mid * (1 + CFG.medianBandPct / 100) };
    const window: { bin: BookBin; usdt: number; price: number }[] = [];
    const nearValues: number[] = [];
    for (const bin of bins) {
      const usdt = side === "bid" ? bin.bidUsdt : bin.askUsdt;
      if (!(usdt > 0)) continue;
      const price = (bin.from + bin.to) / 2;
      if (price < lo || price > hi) continue;
      window.push({ bin, usdt, price });
      if (price >= near.lo && price <= near.hi) nearValues.push(usdt);
    }
    if (window.length < DEFAULTS.book.minNonzeroBins) continue;
    const edge = side === "bid" ? common?.bid ?? null : common?.ask ?? null;
    const homogeneous = edge === null ? window : window.filter((w) => (side === "bid" ? w.price >= edge : w.price <= edge));
    const statsSet = homogeneous.length >= DEFAULTS.book.minNonzeroBins ? homogeneous : window;
    const values = statsSet.map((w) => w.usdt);
    const med = median(values);
    const mad = median(values.map((v) => Math.abs(v - med)));
    const nearStats = statsSet === window ? nearValues : statsSet.filter((w) => w.price >= near.lo && w.price <= near.hi).map((w) => w.usdt);
    const floor = Math.max(CFG.minUsdt, CFG.medianMult * median(nearStats));
    for (const { bin, usdt, price } of window) {
      if (usdt < floor) continue;
      const z = robustZ(usdt, med, mad);
      if (z < CFG.zRobust) continue;
      out.push({ side, from: bin.from, to: bin.to, price, usdt, z });
    }
  }
  return out;
}

interface Tracked extends WallCandidate {
  firstSeen: number;
  lastSeen: number;
  /**
   * Closest mid came to the Wall from its last sighting through the grace, % of mid: «исчезла, когда цена была
   * дальше 0,1%» is judged over that span, so a Wall the price ate and then left is not «снята».
   */
  nearestPct: number;
}

export interface TrackContext {
  /** Book time, exchange ms. */
  now: number;
  mid: number;
  atr?: number | null;
  /** Average 1m turnover over the last hour, USDT. */
  qvPerMin?: number | null;
  /** USDT the book holds now on `side` between `from` and `to` (chart units), for telling a pulled Wall from a shrunk bin. */
  sideUsdt(side: WallSide, from: number, to: number): number;
}

/**
 * Rule 3 of PRD §6 and the «снята» label. Bins move with the zoom (their step does), so a candidate is the same Wall
 * as a tracked one when their price ranges overlap on the same side; it keeps the earliest first-seen time. A Wall
 * missing from a frame is kept for `graceSec` (the 100 ms book flickers around the thresholds) before it is gone.
 * A gone Wall that had been confirmed, sat more than `pulledFarPct` from mid and left less than `pulledFrac` of its
 * USDT in its range was pulled: it is reported for `pulledShowSec`.
 */
export class WallTracker {
  private tracked: Tracked[] = [];
  private pulledList: PulledWall[] = [];

  reset(): void {
    this.tracked = [];
    this.pulledList = [];
  }

  update(candidates: readonly WallCandidate[], ctx: TrackContext): { walls: Wall[]; pulled: PulledWall[] } {
    const { now, mid } = ctx;
    const matched = new Set<Tracked>();
    const next: Tracked[] = [];
    for (const c of candidates) {
      let firstSeen = now;
      for (const t of this.tracked) {
        if (t.side !== c.side || !(t.from < c.to && c.from < t.to)) continue;
        matched.add(t);
        firstSeen = Math.min(firstSeen, t.firstSeen);
      }
      next.push({ ...c, firstSeen, lastSeen: now, nearestPct: (Math.abs(c.price - mid) / mid) * 100 });
    }
    for (const t of this.tracked) {
      if (matched.has(t)) continue;
      const nearestPct = Math.min(t.nearestPct, (Math.abs(t.price - mid) / mid) * 100);
      if (now - t.lastSeen <= CFG.graceSec * 1000) {
        // not shown, but a return within the grace keeps its age
        next.push({ ...t, nearestPct });
        continue;
      }
      const wasConfirmed = t.lastSeen - t.firstSeen >= CFG.persistSec * 1000;
      const far = nearestPct > CFG.pulledFarPct;
      if (wasConfirmed && far && ctx.sideUsdt(t.side, t.from, t.to) < CFG.pulledFrac * t.usdt) {
        this.pulledList.push({ side: t.side, price: t.price, usdt: t.usdt, at: now });
      }
    }
    this.tracked = next;
    this.pulledList = this.pulledList.filter((p) => now - p.at <= CFG.pulledShowSec * 1000 && now >= p.at);
    const walls: Wall[] = [];
    for (const t of next) {
      if (t.lastSeen !== now) continue;
      const ageMs = now - t.firstSeen;
      const dist = Math.abs(t.price - mid);
      walls.push({
        side: t.side, from: t.from, to: t.to, price: t.price, usdt: t.usdt, z: t.z,
        firstSeen: t.firstSeen, ageSec: ageMs / 1000, confirmed: ageMs >= CFG.persistSec * 1000,
        distPct: (dist / mid) * 100,
        distAtr: ctx.atr && ctx.atr > 0 ? dist / ctx.atr : null,
        absorbSec: ctx.qvPerMin && ctx.qvPerMin > 0 ? (t.usdt / ctx.qvPerMin) * 60 : null,
        pulls: 0,
      });
    }
    return { walls, pulled: [...this.pulledList] };
  }
}

/**
 * Imbalance of PRD §6 «Дисбаланс стакана»: `I = (B − A) / (B + A)` over the bids and asks within ±x% of mid, from −1
 * (sellers press) to +1 (buyers press); null when the band holds nothing.
 */
export function imbalance(bidUsdt: number, askUsdt: number): number | null {
  const total = bidUsdt + askUsdt;
  return total > 0 ? (bidUsdt - askUsdt) / total : null;
}

/** «≈ 3 мин», «≈ 40 с», «≈ 2 ч» for the absorb time. */
export function formatAbsorb(sec: number): string {
  if (sec < 60) return `≈ ${Math.max(1, Math.round(sec))} с`;
  if (sec < 3600) return `≈ ${Math.round(sec / 60)} мин`;
  return `≈ ${Number((sec / 3600).toFixed(1))} ч`;
}

/** «снимали 3 раза»: how many times a Wall was pulled at this level. */
export function pullsText(pulls: number): string {
  const few = pulls % 10 >= 2 && pulls % 10 <= 4 && !(pulls % 100 >= 12 && pulls % 100 <= 14);
  return `снимали ${pulls} ${few ? "раза" : "раз"}`;
}

/**
 * What the chart knows for a Wall (PRD §6): ATR(14) of its timeframe, and the average 1m turnover over the last hour
 * from its closed candles (12 candles of 5m, 4 of 15m, 1 of 1h), USDT a minute. Null where the candles do not reach.
 */
export function wallMarketContext(candles: readonly Candle[], candleMs: number): { atr: number | null; qvPerMin: number | null } {
  const closed = candles.slice(-Math.max(CFG.atrPeriod * 15, CFG.turnoverMin) - 1).filter((c) => c.closed);
  // Wilder's ATR settles within a few periods: the tail is enough
  const atr = atrWilder(closed.slice(-CFG.atrPeriod * 15), CFG.atrPeriod).at(-1) ?? null;
  return { atr, qvPerMin: hourTurnoverPerMin(closed, candleMs) };
}

/**
 * Average 1m turnover over the last `turnoverMin` minutes from the closed candles of the chart's timeframe (12 candles
 * of 5m, 4 of 15m, 1 of 1h), USDT a minute; null where the candles do not reach. Shared by the Walls' absorb time and
 * the big-trade tape's threshold (PRD §6, §8).
 */
export function hourTurnoverPerMin(candles: readonly Candle[], candleMs: number, minutes: number = CFG.turnoverMin): number | null {
  const n = Math.max(1, Math.round((minutes * 60_000) / candleMs));
  const last = candles.slice(-n - 2).filter((c) => c.closed).slice(-n);
  return last.length === n ? last.reduce((s, c) => s + c.qv, 0) / ((n * candleMs) / 60_000) : null;
}
