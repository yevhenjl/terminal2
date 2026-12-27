// «Просыпаются» (PRD §10.11): coins that suddenly trade many times more than they usually do, while their price has not gone
// far yet. The rule and the numbers over the list come from `.scratch/waking-coins/RESULTS.md`; they change together.

import { DEFAULTS } from "@/config/defaults";
import { PriceRing } from "@/lib/screener/price-ring";
import type { Candle } from "@/lib/types";
import type { WakingEvent, WakingRow } from "./events";

const CFG = DEFAULTS.waking;
const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;

/** Turnover of whole hours from `t0` (the start of one), USDT; 0 where nothing is known or was traded. */
export interface HourlyTurnover {
  t0: number;
  q: ArrayLike<number>;
}

/** The coin's usual hour at `ts`: the median of the last `baseHours` whole hours; null with too few of them. */
export function usualHour({ t0, q }: HourlyTurnover, ts: number): number | null {
  const end = Math.min(q.length, Math.floor((ts - t0) / HOUR_MS));
  const hours: number[] = [];
  for (let i = Math.max(0, end - CFG.baseHours); i < end; i++) if (q[i] > 0) hours.push(q[i]);
  if (hours.length < CFG.minBaseHours) return null;
  return hours.sort((a, b) => a - b)[hours.length >> 1];
}

/** Turnover between two moments out of whole hours, each spread evenly over its 60 minutes. */
export function turnoverBetween({ t0, q }: HourlyTurnover, from: number, to: number): number {
  let sum = 0;
  for (let i = Math.max(0, Math.floor((from - t0) / HOUR_MS)); i < q.length; i++) {
    const start = t0 + i * HOUR_MS;
    if (start >= to) break;
    sum += q[i] * (Math.min(to, start + HOUR_MS) - Math.max(from, start)) / HOUR_MS;
  }
  return sum;
}

export interface WakingMarket {
  symbol: string;
  /** Extremes of the rolling 24 h; 0 until known. */
  high24h: number;
  low24h: number;
  change24hPct: number;
  /** Turnover of the rolling 24 h. */
  quoteVolume24h: number;
}

export interface WakingStep {
  event: WakingEvent;
  /** Coins to tell the chat of: above their threshold for the first time in `telegram.repeatHours`. */
  woke: WakingRow[];
}

/** What «Пампы» know of a coin on their list. */
export type PumpHabit = Pick<WakingRow, "strong"> & { pumps: number };

export interface WakingLookups {
  /** Change of OI over 15 minutes, percent. */
  oiChange: (symbol: string) => number | null;
  /** Null for a coin that is not on «Пампы». */
  pumps: (symbol: string) => PumpHabit | null;
}

interface Known {
  hourly: HourlyTurnover;
  usual: number | null;
  /** When it was read, to read it again. */
  at: number;
}

/**
 * The turnover of the last hour comes from the 24h turnover of the stream, without a request: what the 24 h grew by within the
 * hour, plus what left them meanwhile, the same hour of yesterday, which the hourly candles of «Пампы» know.
 */
export class WakingCoins {
  /** 24h turnover at the start of each of the last minutes. */
  private readonly minutes = new Map<string, PriceRing>();
  private readonly known = new Map<string, Known>();
  private readonly since = new Map<string, number>();
  /** When the chat was last told of a coin; a coin already awake at the first look counts as told. */
  private readonly told = new Map<string, number>();
  private readonly looked = new Set<string>();

  constructor(private readonly load: (symbol: string, from: number, hours: number) => HourlyTurnover | null) {}

  /** Once a minute, with a live 24h turnover. */
  sample(symbol: string, ts: number, quoteVolume24h: number): void {
    this.ring(symbol).backfill(Math.floor(ts / MIN_MS), quoteVolume24h); // keeps the minute's first value
  }

  /** After a start: the 1m candles of the last hour stand in for the samples that were not taken. */
  backfill(symbol: string, candles: readonly Candle[], ts: number, quoteVolume24h: number): void {
    const known = this.read(symbol, ts);
    if (!known || quoteVolume24h <= 0) return;
    let traded = 0;
    for (const c of candles.toReversed()) {
      traded += c.qv;
      const left = turnoverBetween(known.hourly, c.t - DAY_MS, ts - DAY_MS);
      this.ring(symbol).backfill(Math.floor(c.t / MIN_MS), quoteVolume24h - traded + left);
    }
  }

  /** Turnover of the last 60 minutes; null while it is not known for a whole hour. */
  hourTurnover(symbol: string, ts: number, quoteVolume24h: number): number | null {
    const known = this.known.get(symbol);
    const before = this.minutes.get(symbol)?.priceAt(Math.floor(ts / MIN_MS) - 60) ?? null;
    if (!known || before === null) return null;
    return Math.max(0, quoteVolume24h - before + turnoverBetween(known.hourly, ts - DAY_MS - HOUR_MS, ts - DAY_MS));
  }

  /** The list of now. */
  step(markets: readonly WakingMarket[], ts: number, { oiChange, pumps }: WakingLookups): WakingStep {
    this.refresh(markets, ts);
    const rows: WakingRow[] = [];
    const awake = new Set<string>();
    const fresh = new Set<string>();
    for (const { symbol, high24h, low24h, change24hPct, quoteVolume24h } of markets) {
      const usual = this.known.get(symbol)?.usual ?? null;
      const hourTurnover = usual === null ? null : this.hourTurnover(symbol, ts, quoteVolume24h);
      if (usual === null || hourTurnover === null || low24h <= 0) continue;
      const first = !this.looked.has(symbol);
      this.looked.add(symbol);
      const times = hourTurnover / usual;
      const rangePct = (high24h / low24h - 1) * 100;
      const enough = this.since.has(symbol) ? CFG.leaveTimes : CFG.minTimes;
      if (times < enough || hourTurnover < CFG.minHourTurnover || rangePct >= CFG.maxRangePct) continue;
      awake.add(symbol);
      if (first) fresh.add(symbol);
      if (!this.since.has(symbol)) this.since.set(symbol, ts);
      rows.push({ symbol, times, hourTurnover, rangePct, change24hPct, oiChg15mPct: null, pumps: null, strong: false, ...pumps(symbol), since: this.since.get(symbol)! });
    }
    for (const symbol of this.since.keys()) if (!awake.has(symbol)) this.since.delete(symbol);
    rows.sort((a, b) => Number(b.strong) - Number(a.strong) || b.times - a.times || a.symbol.localeCompare(b.symbol));
    const shown = rows.slice(0, CFG.showTop).map((row) => ({ ...row, oiChg15mPct: oiChange(row.symbol) }));
    return { event: { ts, rows: shown }, woke: this.wake(shown, fresh, ts) };
  }

  /** Which rows the chat may hear of, once a coin in `repeatHours`. */
  private wake(rows: readonly WakingRow[], fresh: ReadonlySet<string>, ts: number): WakingRow[] {
    const { strongMinTimes, minTimes, repeatHours } = CFG.telegram;
    const woke: WakingRow[] = [];
    for (const row of rows) {
      if (row.times < (row.strong ? strongMinTimes : minTimes) || ts - (this.told.get(row.symbol) ?? -Infinity) < repeatHours * HOUR_MS) continue;
      this.told.set(row.symbol, ts);
      if (!fresh.has(row.symbol)) woke.push(row);
    }
    return woke;
  }

  /** The usual hours are read a few coins at a time: new ones first, each again after `refreshMin`. */
  private refresh(markets: readonly WakingMarket[], ts: number): void {
    const due = markets
      .map(({ symbol }) => ({ symbol, at: this.known.get(symbol)?.at ?? -Infinity }))
      .filter(({ at }) => ts - at >= CFG.refreshMin * MIN_MS)
      .sort((a, b) => a.at - b.at);
    for (const { symbol } of due.slice(0, CFG.refreshPerStep)) this.read(symbol, ts);
  }

  private read(symbol: string, ts: number): Known | null {
    const from = Math.floor((ts - CFG.baseHours * HOUR_MS) / DAY_MS) * DAY_MS;
    const hourly = this.load(symbol, from, Math.ceil((ts - from) / HOUR_MS));
    const known = { hourly: hourly ?? { t0: from, q: [] }, usual: hourly && usualHour(hourly, ts), at: ts };
    this.known.set(symbol, known);
    return hourly && known;
  }

  private ring(symbol: string): PriceRing {
    let ring = this.minutes.get(symbol);
    if (!ring) this.minutes.set(symbol, (ring = new PriceRing(62)));
    return ring;
  }
}
