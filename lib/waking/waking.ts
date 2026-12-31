// «Просыпаются» (PRD §10.11): coins that suddenly trade many times more than they usually do, while their price has not gone
// far yet. The rule and the numbers over the list come from `.scratch/waking-coins/RESULTS.md`; they change together.

import { DEFAULTS } from "@/config/defaults";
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

/** Turnover between two moments out of steps of `stepMs` from `t0`, each spread evenly over its length. */
export function turnoverBetween({ t0, q }: HourlyTurnover, from: number, to: number, stepMs = HOUR_MS): number {
  let sum = 0;
  for (let i = Math.max(0, Math.floor((from - t0) / stepMs)); i < q.length; i++) {
    const start = t0 + i * stepMs;
    if (start >= to) break;
    sum += q[i] * (Math.min(to, start + stepMs) - Math.max(from, start)) / stepMs;
  }
  return sum;
}

/** A turnover of the rolling 24 h and the moment it is of, by the exchange: the stream renews it only when the coin trades. */
export interface DayTurnover {
  quoteVolume24h: number;
  asOf: number;
}

export interface WakingMarket extends DayTurnover {
  symbol: string;
  /** The last price; null until it is known. */
  last: number | null;
  /** Extremes of the rolling 24 h; 0 until known. */
  high24h: number;
  low24h: number;
  change24hPct: number;
  /** It has traded since the stream began or came back: before that nobody knows what it did meanwhile. */
  live: boolean;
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
  /** Null for a coin that is not on «Пампы», undefined while their list is not made yet. */
  pumps: (symbol: string) => PumpHabit | null | undefined;
}

export interface WakingSources {
  /** Stored turnover of `hours` whole hours from `from` (a UTC midnight); null when there is none. */
  hourly: (symbol: string, from: number, hours: number) => HourlyTurnover | null;
  /** 1m candles of the last hour, the forming one too; without it the list waits an hour for its own samples. */
  lastHour?: (symbol: string) => Promise<Candle[]>;
  /** The 24h turnover of a coin now, to join those candles with. */
  now: (symbol: string) => { ts: number } & DayTurnover;
  /** The 60 1m candles from `from`, the start of an hour of yesterday; without it such an hour counts as an even one. */
  minutes?: (symbol: string, from: number) => Promise<Candle[]>;
  onError?: (error: unknown, symbol: string) => void;
}

interface Known {
  hourly: HourlyTurnover | null;
  usual: number | null;
  /** When it is read again. */
  due: number;
}

/** What was traded in the hour before `at`, by minutes from `t0`, and the 24h turnover known at that moment. */
interface Anchor extends HourlyTurnover { at: number; day: DayTurnover }

/** `value` is null when yesterday's part, [from, to), is not known to the minute; the turnover is then `upTo` at the most. */
interface Estimate { value: number | null; upTo: number; from: number; to: number }

/**
 * The turnover of the last hour comes from the 24h turnover of the stream: what the 24 h grew by within the hour, plus what left
 * them meanwhile, the same hour of yesterday. The hourly candles of «Пампы» know that hour. One that was busier than usual is
 * asked for by the minute, or a burst of yesterday would look like one of today. What has left is told by the time of the coin's
 * last trade and not by the clock: until it trades again, its 24 h still hold the minutes that have left since. Everything not
 * known yet is unknown, not asleep.
 */
export class WakingCoins {
  /** 24h turnover at the start of each of the last minutes, by minute. */
  private readonly samples = new Map<string, Map<number, DayTurnover>>();
  private readonly anchors = new Map<string, Anchor>();
  private readonly known = new Map<string, Known>();
  /** Minutes of yesterday's busy hours, by the start of the hour. */
  private readonly details = new Map<string, Map<number, HourlyTurnover>>();
  private readonly loading = new Set<string>();
  private readonly retryAt = new Map<string, number>();
  /** Coins whose last hour has to be loaded, after a start or a gap. */
  private readonly missing = new Set<string>();

  /** When a coin came into the list, and its price then. */
  private readonly since = new Map<string, { at: number; price: number | null }>();
  private readonly shown = new Map<string, { row: WakingRow; at: number }>();
  /** When the chat was last told of a coin; a coin already awake at the first look counts as told. */
  private readonly told = new Map<string, number>();
  private readonly looked = new Set<string>();
  /** Awake at the first look, when «Пампы» could not say yet whether a lower threshold holds for them, and when that was. */
  private readonly early = new Map<string, number>();

  constructor(private readonly from: WakingSources) {}

  /** Once a minute, with a live 24h turnover. */
  sample(symbol: string, ts: number, { quoteVolume24h, asOf }: DayTurnover): void {
    let samples = this.samples.get(symbol);
    if (!samples) this.samples.set(symbol, (samples = new Map()));
    const minute = Math.floor(ts / MIN_MS);
    if (samples.has(minute)) return; // the first value of the minute stands for its start
    samples.set(minute, { quoteVolume24h, asOf });
    for (const m of samples.keys()) if (m < minute - 60 - CFG.gapMin) samples.delete(m);
  }

  /** The samples of the last minutes were not taken: the last hour of these coins is loaded, a few of them at a step. */
  reload(symbols: Iterable<string>): void {
    if (this.from.lastHour) for (const symbol of symbols) this.missing.add(symbol);
  }

  /** The 1m candles of the last hour stand in for samples that were not taken. `ts`: when they came. */
  backfill(symbol: string, candles: readonly Candle[], ts: number, { quoteVolume24h, asOf }: DayTurnover): void {
    this.missing.delete(symbol);
    const t0 = candles[0]?.t;
    if (t0 === undefined || quoteVolume24h <= 0) return;
    const q = new Float64Array(Math.ceil((ts - t0) / MIN_MS));
    for (const c of candles) {
      const i = Math.round((c.t - t0) / MIN_MS);
      if (i >= 0 && i < q.length) q[i] = c.qv;
    }
    this.anchors.set(symbol, { t0, q, at: ts, day: { quoteVolume24h, asOf } });
  }

  /** Turnover of the last 60 minutes; null while it is not known at all. */
  hourTurnover(symbol: string, ts: number, day: DayTurnover): Estimate | null {
    const start = ts - HOUR_MS;
    const anchor = this.anchors.get(symbol);
    if (anchor && start < anchor.at) {
      if (anchor.t0 > start + CFG.gapMin * MIN_MS) return null;
      // its last minute is not over: what was traded in it counts as a whole
      const lastMin = anchor.t0 + (anchor.q.length - 1) * MIN_MS;
      const before = turnoverBetween(anchor, start, lastMin, MIN_MS) + (start <= lastMin ? anchor.q[anchor.q.length - 1] : 0);
      return this.withYesterday(symbol, before, anchor.day, day);
    }
    const samples = this.samples.get(symbol);
    const minute = Math.floor(start / MIN_MS);
    for (let m = minute; m >= minute - CFG.gapMin; m--) {
      const then = samples?.get(m);
      if (then) return this.withYesterday(symbol, 0, then, day);
    }
    return null;
  }

  /** `before` and what was traded between two 24h turnovers: what they grew by and what left them, which goes by whole minutes. */
  private withYesterday(symbol: string, before: number, then: DayTurnover, now: DayTurnover): Estimate | null {
    const { hourly, usual } = this.known.get(symbol) ?? {};
    if (!hourly || usual == null) return null;
    const grown = before + now.quoteVolume24h - then.quoteVolume24h;
    const [a, b] = [then, now].map(({ asOf }) => Math.floor(asOf / MIN_MS) * MIN_MS - DAY_MS);
    let value = grown;
    let upTo = grown;
    let exact = true;
    for (let hour = Math.floor(a / HOUR_MS) * HOUR_MS; hour < b; hour += HOUR_MS) {
      const q = hourly.q[(hour - hourly.t0) / HOUR_MS] ?? 0;
      if (q <= 0) return null; // the candles of that hour are not stored yet
      const detail = this.details.get(symbol)?.get(hour);
      const part = turnoverBetween(detail ?? { t0: hour, q: [q] }, Math.max(a, hour), Math.min(b, hour + HOUR_MS), detail ? MIN_MS : HOUR_MS);
      const even = detail !== undefined || !this.from.minutes || q < CFG.unevenTimes * usual;
      value += part;
      upTo += even ? part : q;
      exact &&= even;
    }
    return { value: exact ? Math.max(0, value) : null, upTo: Math.max(0, upTo), from: a, to: b };
  }

  /** The list of now. */
  step(markets: readonly WakingMarket[], ts: number, { oiChange, pumps }: WakingLookups): WakingStep {
    this.refresh(markets, ts);
    this.loadHours(markets, ts);
    const rows: WakingRow[] = [];
    const kept = new Set<string>();
    const fresh = new Set<string>();
    const asked: { symbol: string; from: number; to: number }[] = [];
    let known = 0;
    for (const market of markets) {
      const { symbol, last: price, high24h, low24h, change24hPct, live } = market;
      const usual = this.known.get(symbol)?.usual ?? null;
      const estimate = usual === null || !live || low24h <= 0 ? null : this.hourTurnover(symbol, ts, market);
      const rangePct = (high24h / low24h - 1) * 100;
      const least = Math.max((this.since.has(symbol) ? CFG.leaveTimes : CFG.minTimes) * (usual ?? 0), CFG.minHourTurnover);
      const hourTurnover = estimate && (estimate.value ?? (estimate.upTo < least || rangePct >= CFG.maxRangePct ? estimate.upTo : null));
      if (usual === null || hourTurnover === null) {
        if (estimate) asked.push({ symbol, from: estimate.from, to: estimate.to });
        // not known is not asleep: it keeps its place, and for a short while its row
        const last = this.shown.get(symbol);
        if (this.since.has(symbol)) kept.add(symbol);
        if (last && ts - last.at < CFG.gapMin * MIN_MS) rows.push(last.row);
        continue;
      }
      known++;
      if (!this.looked.has(symbol)) fresh.add(symbol);
      this.looked.add(symbol);
      if (hourTurnover < least || rangePct >= CFG.maxRangePct) continue;
      kept.add(symbol);
      if (!this.since.has(symbol)) this.since.set(symbol, { at: ts, price });
      const woke = this.since.get(symbol)!;
      const row: WakingRow = {
        symbol, times: hourTurnover / usual, hourTurnover, rangePct, change24hPct, oiChg15mPct: null, pumps: null, strong: false, ...pumps(symbol), since: woke.at,
        sincePct: price !== null && woke.price ? (price / woke.price - 1) * 100 : null,
      };
      this.shown.set(symbol, { row, at: ts });
      rows.push(row);
    }
    for (const symbol of this.since.keys()) if (!kept.has(symbol)) this.since.delete(symbol);
    for (const symbol of this.shown.keys()) if (!kept.has(symbol)) this.shown.delete(symbol);
    this.loadMinutes(asked, ts);
    rows.sort((a, b) => Number(b.strong) - Number(a.strong) || b.times - a.times || a.symbol.localeCompare(b.symbol));
    const listed = rows.slice(0, CFG.showTop).map((row) => ({ ...row, oiChg15mPct: oiChange(row.symbol) }));
    return { event: { ts, rows: listed, known, total: markets.length }, woke: this.wake(listed, fresh, ts, pumps) };
  }

  /** Which rows the chat may hear of, once a coin in `repeatHours`. */
  private wake(rows: readonly WakingRow[], fresh: ReadonlySet<string>, ts: number, pumps: WakingLookups["pumps"]): WakingRow[] {
    const { strongMinTimes, minTimes, repeatHours } = CFG.telegram;
    const woke: WakingRow[] = [];
    for (const [symbol, at] of this.early) {
      const habit = pumps(symbol);
      if (habit === undefined) continue;
      this.early.delete(symbol);
      // above its threshold already then, only nobody knew that it was the lower one
      if (habit?.strong && !this.told.has(symbol)) this.told.set(symbol, at);
    }
    for (const row of rows) {
      const { symbol, times, strong } = row;
      if (fresh.has(symbol) && pumps(symbol) === undefined) this.early.set(symbol, ts);
      if (times < (strong ? strongMinTimes : minTimes) || ts - (this.told.get(symbol) ?? -Infinity) < repeatHours * HOUR_MS) continue;
      this.told.set(symbol, ts);
      if (!fresh.has(symbol)) woke.push(row);
    }
    return woke;
  }

  /** The usual hours are read a few coins at a time: new ones first, each again after `refreshMin`. */
  private refresh(markets: readonly WakingMarket[], ts: number): void {
    const due = markets
      .map(({ symbol }) => ({ symbol, due: this.known.get(symbol)?.due ?? -Infinity }))
      .filter(({ due }) => ts >= due)
      .sort((a, b) => a.due - b.due);
    for (const { symbol } of due.slice(0, CFG.refreshPerStep)) this.read(symbol, ts);
  }

  private read(symbol: string, ts: number): void {
    const from = Math.floor((ts - CFG.baseHours * HOUR_MS) / DAY_MS) * DAY_MS;
    let hourly: HourlyTurnover | null = null;
    try {
      hourly = this.from.hourly(symbol, from, Math.ceil((ts - from) / HOUR_MS));
    } catch (error) {
      this.from.onError?.(error, symbol); // one unreadable coin must not hold up the others
    }
    // the candles of the last hours come some time after a start: a coin without them is looked at again soon
    const whole = hourly !== null && [0, 1].every((k) => hourly!.q[Math.floor((ts - DAY_MS - from) / HOUR_MS) - k] > 0);
    this.known.set(symbol, { hourly, usual: hourly && usualHour(hourly, ts), due: ts + (whole ? CFG.refreshMin : 1) * MIN_MS });
  }

  /** The last hour of the coins that miss it, once their 24h turnover is a live one. */
  private loadHours(markets: readonly WakingMarket[], ts: number): void {
    const { lastHour } = this.from;
    if (!lastHour || this.missing.size === 0) return;
    const live = new Set(markets.filter((m) => m.live).map((m) => m.symbol));
    const key = (symbol: string) => `hour ${symbol}`;
    for (const symbol of [...this.missing].filter((s) => live.has(s) && !this.failed(key(s), ts)).slice(0, CFG.loadPerStep)) {
      this.run(key(symbol), symbol, ts, async () => {
        const candles = await lastHour(symbol);
        const now = this.from.now(symbol);
        this.backfill(symbol, candles, now.ts, now);
      });
    }
  }

  /** Yesterday's busy hours that the last hour of these coins needs. */
  private loadMinutes(asked: readonly { symbol: string; from: number; to: number }[], ts: number): void {
    const { minutes } = this.from;
    if (!minutes) return;
    let left = CFG.loadPerStep;
    for (const { symbol, from, to } of asked) {
      const first = Math.floor(from / HOUR_MS) * HOUR_MS;
      const { hourly, usual } = this.known.get(symbol)!;
      const details = this.details.get(symbol) ?? new Map<number, HourlyTurnover>();
      this.details.set(symbol, details);
      for (const hour of details.keys()) if (hour < first) details.delete(hour);
      for (let hour = first; hour < to; hour += HOUR_MS) {
        const q = hourly!.q[(hour - hourly!.t0) / HOUR_MS] ?? 0;
        const key = `minutes ${symbol} ${hour}`;
        if (q < CFG.unevenTimes * usual! || details.has(hour) || left <= 0 || this.failed(key, ts)) continue;
        left--;
        this.run(key, symbol, ts, async () => {
          const candles = await minutes(symbol, hour);
          const byMinute = new Float64Array(60);
          for (const c of candles) if (c.t >= hour && c.t < hour + HOUR_MS) byMinute[(c.t - hour) / MIN_MS] = c.qv;
          details.set(hour, { t0: hour, q: byMinute });
        });
      }
    }
  }

  /** It failed less than a minute ago: it is not tried yet, and takes no other's turn. */
  private failed(key: string, ts: number): boolean {
    return ts < (this.retryAt.get(key) ?? -Infinity);
  }

  /** One request at a time for each thing asked for; one that fails is tried again after a minute. */
  private run(key: string, symbol: string, ts: number, load: () => Promise<void>): void {
    if (this.loading.has(key)) return;
    this.loading.add(key);
    void load().then(() => this.retryAt.delete(key), (error) => {
      this.retryAt.set(key, ts + MIN_MS);
      this.from.onError?.(error, symbol);
    }).finally(() => this.loading.delete(key));
  }
}
