import { DEFAULTS } from "@/config/defaults";
import { ALL_BOOK_TICKER, ALL_MARK_PRICE, parseBookTicker, parseMarkPriceArr, spreadBps } from "@/lib/exchange/binance/all-market";
import { klinesWeight } from "@/lib/exchange/binance/klines";
import { atrWilder, ema } from "@/lib/indicators/core";
import {
  beta, choppiness, costRatio, cvdSum, efficiencyRatio, hourOfDayProfile, natr, relativeStrength, returnPct, rvolHour,
  rvolTimeOfDay,
} from "@/lib/indicators/scalp";
import { consoleLogger, type Logger } from "@/lib/log";
import type { BreakoutRow, ImpulseRow } from "@/lib/screener/events";
import type { Candle, Settings, Side } from "@/lib/types";
import type { WsManager } from "@/lib/ws/ws-manager";
import { activeCalibration, decileOf } from "./calibration";
import type { RatingEvent, RatingFeaturesWire, ScalpRatingRow } from "./events";
import { byMoveToCost } from "./order";
import { RatingRanker } from "./ranking";
import { direction, score, setupScore, type ComponentKey, type RatingInputs, type RatingSignal, type RatingThresholds, type RatingWeights, type Score } from "./score";
import { SideAges, type SideAge } from "./side-age";
import { SpreadMedian } from "./spread-median";

const CFG = DEFAULTS.rating;
const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
const TOD_RETRY_MS = 10 * MIN_MS;
const M5_MS = 5 * MIN_MS;

/** A background REST job (the daily 1h candles), run by the screener's warm-up queue behind the warm-up itself. */
export interface BackgroundJob {
  key: string;
  weight: number;
  run: () => Promise<void>;
}

/** The trader's settings the rating is calculated with (PRD §10.6: weights and thresholds change without a restart). */
export interface RatingSettings {
  weights: RatingWeights;
  thresholds: RatingThresholds;
  /** fee_taker of the cost ratio, in bps a side. */
  takerFeeBps: number;
  directionMode: Settings["directionMode"];
  /** What raises the Impulses that d and s_setup come from. */
  impulseMode?: Settings["impulseMode"];
  /** The calibration the trader applied; it counts only while the rest here is what it was made with. */
  calibration?: Settings["srCalibration"];
}

export interface RatingEngineOptions {
  /** The screener's Binance manager: `!bookTicker` goes on `public`, `!markPrice@arr@1s` on `market`. */
  ws: Pick<WsManager, "subscribe">;
  /** `klines?interval=1h&limit=…` of a symbol (RVOLᵗᵒᵈ, loaded once a UTC day). */
  loadHourly: (symbol: string, limit: number) => Promise<Candle[]>;
  /** Puts a job on the background queue; false when one with that key is already waiting or running. */
  schedule: (job: BackgroundJob) => boolean;
  /** `GET /fapi/v1/fundingInfo`: funding interval in hours of the symbols that deviate from 8 h. */
  loadFundingInfo: () => Promise<Map<string, number>>;
  /** OI change in percent over `minutes` (Bybit, OI fallback for Candidates); null = unknown. */
  oiChangePct: (symbol: string, minutes: number) => number | null;
  /** Read at every recalculation, so a change in the settings applies at the next one. */
  settings: () => RatingSettings;
  /** The side of a Reversal Setup in «Триггер» (PRD §10.7), once that module exists. */
  reversalSide?: (symbol: string) => Side | null;
  /** False with FIXTURES=1: the recording has no `fundingInfo` and no 1h candles, so neither is asked for. */
  remoteLoads?: boolean;
  log?: Logger;
}

/** What the screener hands over at a recalculation. */
export interface RatingContext {
  ts: number;
  universe: ReadonlySet<string>;
  /** Closed 5m candles of a warm symbol, oldest first; null while it warms up. */
  candles5m: (symbol: string) => readonly Candle[] | null;
  turnover: (symbol: string) => number;
  /** When the symbol's price last ticked (exchange ms); null = never. */
  lastTickAt: (symbol: string) => number | null;
  impulses: readonly ImpulseRow[];
  breakouts: readonly BreakoutRow[];
}

interface TodProfile {
  day: number;
  profile: (number | null)[];
}

/**
 * The Scalp Rating (PRD §10.6) of the Universe, recalculated every `rating.recalcSec`: keeps the spread median from
 * `!bookTicker`, the funding from `!markPrice@arr@1s` (normalised by `fundingInfo`), and the 14-day time-of-day
 * volume profile from 1h candles; reads the rest (5m candles, turnover, Signals, OI) from the screener.
 */
export class RatingEngine {
  private readonly spreads = new SpreadMedian(CFG.spreadWindowMin * MIN_MS);
  private readonly funding = new Map<string, { rate: number; next: number }>();
  private fundingIntervals: Map<string, number> | null = null;
  private fundingInfoAt = -Infinity;
  private fundingInfoLoading = false;
  private readonly tod = new Map<string, TodProfile>();
  private readonly todRetryAt = new Map<string, number>();
  /** β of each Universe symbol, recomputed only when its newest 5m close or the benchmark's moves on. */
  private readonly betas = new Map<string, { t: number; benchT: number; beta: number | null }>();
  private readonly ranker = new RatingRanker(CFG.emaAlpha, CFG.rankHysteresis, Math.round(CFG.smoothingGraceSec / CFG.recalcSec));
  private readonly sides = new SideAges(CFG.side.windowH);
  private lastAt = -Infinity;
  private latestEvent: RatingEvent | null = null;
  private unsubscribers: (() => void)[] = [];
  private nowMs = 0;
  private readonly log: Logger;

  constructor(private readonly opts: RatingEngineOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  start(): void {
    if (this.unsubscribers.length > 0) return;
    this.unsubscribers = [
      this.opts.ws.subscribe("public", [ALL_BOOK_TICKER], (m) => this.onBookTicker(m)),
      this.opts.ws.subscribe("market", [ALL_MARK_PRICE], (m) => this.onMarkPrice(m)),
    ];
  }

  stop(): void {
    for (const off of this.unsubscribers) off();
    this.unsubscribers = [];
    this.lastAt = -Infinity;
  }

  /** The last recalculation, for the SSE `snapshot`. */
  latest(): RatingEvent | null {
    return this.latestEvent;
  }

  /** Called every second; recalculates when `recalcSec` passed and returns the new event, else null. */
  tick(ctx: RatingContext): RatingEvent | null {
    this.nowMs = ctx.ts;
    if (ctx.ts - this.lastAt < CFG.recalcSec * 1000) return null;
    this.lastAt = ctx.ts;
    this.refreshFundingInfo(ctx.ts);
    try {
      this.latestEvent = this.recalc(ctx);
    } catch (error) {
      this.log.warn("rating: recalculation failed", { error: String(error) });
      return null;
    }
    return this.latestEvent;
  }

  /** Spread median of a symbol now (bps), for tests and the health page. */
  spreadMedian(symbol: string, now: number): number | null {
    return this.spreads.median(symbol, now);
  }

  /**
   * SR of one symbol right now, before the smoothing (step 5): what a notification of a Signal raised this second
   * is filtered by (PRD §13.1), since the smoothed SR only takes the new Signal's s_setup in over the next
   * recalculations. `signal` is the Signal being notified: its side and setup are scored even when another Signal of
   * the symbol would give the rating's d; without it the symbol's strongest Signal is used, as in a recalculation.
   * Null when the symbol has no rating (warming up, outside the Universe, excluded at step 1).
   */
  instantSr(symbol: string, ctx: RatingContext, signal?: RatingSignal | null): number | null {
    if (!ctx.universe.has(symbol)) return null;
    const candles = ctx.candles5m(symbol);
    if (!candles) return null;
    try {
      const s = signal ?? pickSignals(ctx.impulses, ctx.breakouts).get(symbol) ?? null;
      const row = this.evaluate(symbol, candles, ctx, this.benchIndex(ctx), s, this.opts.settings());
      return row ? row.row.srRaw : null;
    } catch (error) {
      this.log.warn("rating: instant SR failed", { symbol, error: String(error) });
      return null;
    }
  }

  private benchIndex(ctx: RatingContext): Map<number, number> | null {
    const bench = ctx.candles5m(CFG.benchmark);
    return bench ? new Map(bench.map((k) => [k.t, k.c])) : null;
  }

  private onBookTicker(message: unknown): void {
    const t = parseBookTicker(message);
    if (t) this.spreads.add(t.symbol, this.nowMs || Date.now(), spreadBps(t.bid, t.ask));
  }

  private onMarkPrice(message: unknown): void {
    const items = parseMarkPriceArr(message);
    if (!items) return;
    for (const u of items) this.funding.set(u.symbol, { rate: u.rate, next: u.nextFundingTime });
  }

  private refreshFundingInfo(now: number): void {
    if (this.opts.remoteLoads === false || this.fundingInfoLoading || now - this.fundingInfoAt < CFG.fundingInfoRefreshMin * MIN_MS) return;
    this.fundingInfoLoading = true;
    this.opts.loadFundingInfo()
      .then((info) => {
        this.fundingIntervals = info;
        this.fundingInfoAt = now;
      })
      .catch((error: unknown) => {
        // try again in a minute; until then a symbol reads as 8-hour only if the map was loaded before
        this.fundingInfoAt = now - CFG.fundingInfoRefreshMin * MIN_MS + MIN_MS;
        this.log.warn("rating: fundingInfo load failed", { error: String(error) });
      })
      .finally(() => { this.fundingInfoLoading = false; });
  }

  /** Funding per 8 h in percent (PRD §2: rate₈ₕ = rate · 8 / fundingIntervalHours); null until both are known. */
  funding8hPct(symbol: string): number | null {
    const f = this.funding.get(symbol);
    if (!f || !this.fundingIntervals) return null;
    const interval = this.fundingIntervals.get(symbol) ?? DEFAULTS.funding.normalize.defaultIntervalH;
    return (f.rate * 100 * DEFAULTS.funding.normalize.toH) / interval;
  }

  /**
   * The 14-day mean 1h turnover of the UTC hour the hour window sits in (the hour of its middle: the window of the
   * last 12 closed 5m candles ending at `windowEnd` spans two clock hours except at hh:00); queues the daily load
   * when the profile is missing or from an earlier day.
   */
  private todMean(symbol: string, ts: number, windowEnd: number): number | null {
    const day = Math.floor(ts / DAY_MS);
    const have = this.tod.get(symbol);
    if (this.opts.remoteLoads !== false && (!have || have.day < day) && ts >= (this.todRetryAt.get(symbol) ?? 0)) {
      this.queueTod(symbol, day);
    }
    return have ? have.profile[new Date(windowEnd - (CFG.hourBars * M5_MS) / 2).getUTCHours()] : null;
  }

  private queueTod(symbol: string, day: number): void {
    const limit = CFG.todDays * 24;
    this.opts.schedule({
      key: `${symbol}@tod`,
      weight: klinesWeight(limit),
      run: async () => {
        try {
          const candles = await this.opts.loadHourly(symbol, limit);
          this.tod.set(symbol, { day, profile: hourOfDayProfile(candles, day * DAY_MS - CFG.todDays * DAY_MS) });
          this.todRetryAt.delete(symbol);
        } catch (error) {
          this.todRetryAt.set(symbol, this.nowMs + TOD_RETRY_MS);
          this.log.info("rating: 1h candles not loaded, RVOL falls back to the 24h turnover", { symbol, error: String(error) });
        }
      },
    });
  }

  private recalc(ctx: RatingContext): RatingEvent {
    const settings = this.opts.settings();
    const bench = ctx.candles5m(CFG.benchmark);
    const benchByT = this.benchIndex(ctx);
    const signals = pickSignals(ctx.impulses, ctx.breakouts);
    const scored: RatedSymbol[] = [];
    let ready = 0;
    for (const map of [this.tod, this.todRetryAt, this.betas]) {
      for (const symbol of [...map.keys()]) if (!ctx.universe.has(symbol)) map.delete(symbol);
    }
    const betas: Record<string, number> = {};
    for (const symbol of ctx.universe) {
      const candles = ctx.candles5m(symbol);
      if (!candles) continue;
      ready++;
      const b = this.betaOf(symbol, candles, bench, benchByT);
      if (b !== null) betas[symbol] = b;
      const row = this.evaluate(symbol, candles, ctx, benchByT, signals.get(symbol) ?? null, settings);
      if (row) scored.push(row);
    }
    const byRaw = new Map(scored.map((s) => [s.row.symbol, s.row]));
    const ages = new Map(scored.map(({ row }) => [row.symbol, this.sides.step(row.symbol, row.side, ctx.ts)]));
    this.sides.prune(ctx.ts);
    const ranked = this.ranker.update(scored.map((s) => ({
      symbol: s.row.symbol, srRaw: s.row.srRaw, eff: s.eff, turnover: s.row.features.quoteVol24h,
    })));
    const scores: RatingEvent["scores"] = {};
    for (const r of ranked) scores[r.symbol] = { sr: round(r.sr, 1)!, side: byRaw.get(r.symbol)!.side };
    const calibration = activeCalibration(settings);
    const all = ranked.map((r, i): ScalpRatingRow => ({ ...byRaw.get(r.symbol)!, ...ages.get(r.symbol)!, rank: i + 1, sr: round(r.sr, 1)! }));
    const movers = new Set(byMoveToCost(all).slice(0, CFG.showMoves));
    const rows = all.filter((row, i) => i < CFG.showTop || movers.has(row)).map((row): ScalpRatingRow => {
      if (!calibration) return row;
      const { expectancyR, hitRate } = decileOf(calibration, row.sr);
      return { ...row, expectancyR, hitRate, calibrated: true };
    });
    // a feed that gives nothing for any symbol is said out loud: without it the rating quietly skips a filter
    const gaps: RatingEvent["gaps"] = [];
    if (scored.length > 0 && scored.every((s) => s.row.features.spreadBps === null)) gaps.push("spread");
    if (scored.length > 0 && scored.every((s) => s.row.features.funding8h === null)) gaps.push("funding");
    return { ts: ctx.ts, rows, scores, betas, warmup: { ready, total: ctx.universe.size }, calibrated: calibration !== null, gaps };
  }

  /** One symbol: null when it is excluded at step 1. */
  private evaluate(
    symbol: string, candles: readonly Candle[], ctx: RatingContext, benchByT: ReadonlyMap<number, number> | null,
    signal: RatingSignal | null, settings: RatingSettings,
  ): RatedSymbol | null {
    const { ts } = ctx;
    const tick = ctx.lastTickAt(symbol);
    if (tick === null || ts - tick > CFG.staleTickSec * 1000) return null;
    const funding = this.funding.get(symbol);
    return rateSymbol({
      symbol, candles, benchByT, signal,
      quoteVol24h: ctx.turnover(symbol),
      spreadBps: this.spreads.median(symbol, ts),
      reversalSide: this.opts.reversalSide?.(symbol) ?? null,
      todMean: (windowEnd) => this.todMean(symbol, ts, windowEnd),
      funding8hPct: this.funding8hPct(symbol),
      fundingInMin: funding ? (funding.next - ts) / MIN_MS : null,
      oiChangePct: (minutes) => this.opts.oiChangePct(symbol, minutes),
    }, settings);
  }

  /**
   * β of a Universe symbol to the benchmark over 24 h, for the context strip (PRD §4), whether or not the symbol passes
   * the rating's filters; computed again only when a new 5m candle closed for it or for the benchmark.
   */
  private betaOf(
    symbol: string, candles: readonly Candle[], bench: readonly Candle[] | null, benchByT: Map<number, number> | null,
  ): number | null {
    const t = candles.at(-1)?.t ?? 0;
    const benchT = bench?.at(-1)?.t ?? 0;
    const have = this.betas.get(symbol);
    if (have && have.t === t && have.benchT === benchT) return have.beta;
    const beta = round(relativeToBenchmark(symbol, candles, benchByT, null).betaValue, 2);
    this.betas.set(symbol, { t, benchT, beta });
    return beta;
  }
}

/** What the rating of one symbol is made of; the functions are only asked once the symbol has passed the filters. */
export interface RatingSource {
  symbol: string;
  /** Closed 5m candles, oldest first. */
  candles: readonly Candle[];
  quoteVol24h: number;
  /** Null = unknown, as every other number here: the filter, the component or the penalty made of it is left out. */
  spreadBps: number | null;
  signal: RatingSignal | null;
  /** The side of a Reversal Setup in «Триггер». */
  reversalSide: Side | null;
  /** Mean 1h turnover at the time of day of the hour that ends at `windowEnd`. */
  todMean: (windowEnd: number) => number | null;
  funding8hPct: number | null;
  /** Minutes to the next funding charge. */
  fundingInMin: number | null;
  oiChangePct: (minutes: number) => number | null;
  /** Closes of the benchmark's 5m candles by their open time. */
  benchByT: ReadonlyMap<number, number> | null;
}

export interface RatedSymbol {
  row: Omit<ScalpRatingRow, "rank" | "sr" | keyof SideAge>;
  /** s_eff, the first tie-breaker. */
  eff: number;
  /** What the components were made of, for the calibration: it needs those of the other side too. */
  inputs: RatingInputs;
  /** The components as SR has them, not rounded. */
  components: Score["components"];
}

/**
 * SR of one symbol (PRD §10.6): the exclusion filters (step 1), then d, the components and the penalties; null when
 * excluded. Pure, shared by the live rating and the backtest.
 */
export function rateSymbol(src: RatingSource, { weights, thresholds, takerFeeBps, directionMode }: RatingSettings): RatedSymbol | null {
  const { symbol, candles, quoteVol24h, spreadBps: spread, signal, funding8hPct: funding8h } = src;
  if (quoteVol24h < thresholds.minQuoteVol24h) return null;
  if (spread !== null && spread > thresholds.maxSpreadBps) return null;
  const natr5 = natr(candles, CFG.atrPeriod);
  const t = thresholds.natr5;
  if (natr5 === null || natr5 < t.zeroBelowPct || natr5 > t.zeroAbovePct) return null;

  const closes = candles.map((k) => k.c);
  const hourReturnPct = returnPct(closes, CFG.hourBars);
  const d = direction(signal, src.reversalSide, hourReturnPct, directionMode);
  if (!d) return null;

  const hour = candles.slice(-CFG.hourBars);
  const hourVolume = hour.reduce((sum, k) => sum + k.qv, 0);
  const tod = rvolTimeOfDay(hourVolume, src.todMean(candles.at(-1)!.t + M5_MS));
  const rvol = tod ?? rvolHour(hourVolume, quoteVol24h);
  const { betaValue, rs } = relativeToBenchmark(symbol, candles, src.benchByT, hourReturnPct);
  const atr = atrWilder(candles, CFG.atrPeriod).at(-1) ?? null;
  const ema20 = ema(closes, CFG.overheatEmaPeriod).at(-1) ?? null;
  const last = closes.at(-1)!;
  const stretchAtr = atr !== null && atr > 0 && ema20 !== null ? Math.abs(last - ema20) / atr : null;
  const oiChg1h = finite(src.oiChangePct(60));
  const cvd1h = hour.length === CFG.hourBars ? cvdSum(hour) : null;
  const cr = spread === null ? null : costRatio(spread, takerFeeBps / 100, natr5);
  const er12 = efficiencyRatio(closes, CFG.erBars);
  const chop = choppiness(candles, CFG.chopPeriod);

  const inputs: RatingInputs = {
    side: d.side, dSource: d.source, signal: d.source === "signal" ? signal : null,
    er12, costRatio: cr, rvol, quoteVol24h, natr5, oiChg1hPct: oiChg1h, cvd1h, rs1hPct: rs, stretchAtr,
    funding8hPct: funding8h, fundingInMin: src.fundingInMin, chop,
  };
  const s = score(inputs, weights, thresholds);

  const features: RatingFeaturesWire = {
    er12: round(er12, 3), costRatio: round(cr, 3), natr5: round(natr5, 3), rvolTod1h: round(rvol, 2),
    rvolSource: tod !== null ? "tod" : rvol !== null ? "24h" : null, beta: round(betaValue, 2), rs: round(rs, 2),
    chop: round(chop, 1), spreadBps: round(spread, 2), quoteVol24h: Math.round(quoteVol24h),
    oiChg15m: round(finite(src.oiChangePct(15)), 2), oiChg1h: round(oiChg1h, 2),
    cvd1h: cvd1h === null ? null : Math.round(cvd1h), funding8h: round(funding8h, 4), hourReturnPct: round(hourReturnPct, 2),
  };
  const sig = d.source === "signal" && signal ? signalBadge(signal) : null;
  return {
    eff: s.components.eff ?? 0, inputs, components: s.components,
    row: {
      symbol, srRaw: round(s.sr, 1)!, side: d.side, dSource: d.source, signal: sig,
      components: roundAll(s.components, 3), points: roundAll(s.points, 1), penalties: s.penalties,
      features, reasons: reasons(s, features, signal), expectancyR: null, hitRate: null, calibrated: false,
    },
  };
}

/** β over 288 5m returns against the benchmark (joined by candle time) and RS₁ₕ in percent. */
export function relativeToBenchmark(symbol: string, candles: readonly Candle[], benchByT: ReadonlyMap<number, number> | null, r1h: number | null): { betaValue: number | null; rs: number | null } {
  if (symbol === CFG.benchmark) return { betaValue: 1, rs: r1h === null ? null : 0 };
  if (!benchByT) return { betaValue: null, rs: null };
  const own: number[] = [];
  const bench: number[] = [];
  // walk back until betaBars + 1 common candles: one side's newest close not in yet, or a missing candle, must not
  // cost the whole β
  for (let i = candles.length - 1; i >= 0 && own.length < CFG.betaBars + 1; i--) {
    const b = benchByT.get(candles[i].t);
    if (b === undefined) continue;
    own.push(candles[i].c);
    bench.push(b);
  }
  own.reverse();
  bench.reverse();
  const betaValue = beta(own, bench, CFG.betaBars);
  // both hour returns over the same aligned candles, so a missing newest benchmark close cannot shift one of them
  const ownR1h = r1h === null ? null : returnPct(own, CFG.hourBars);
  const benchR1h = returnPct(bench, CFG.hourBars);
  const rs = betaValue === null || ownR1h === null || benchR1h === null ? null : relativeStrength(ownR1h, betaValue, benchR1h);
  return { betaValue, rs };
}

/**
 * The Signal of each symbol that gives d and s_setup: an active Impulse or a Breakout that has not failed; with
 * several, the one with the highest s_setup (a confirmed Breakout before an Impulse before a preparing one).
 */
export function pickSignals(impulses: readonly ImpulseRow[], breakouts: readonly BreakoutRow[]): Map<string, RatingSignal> {
  const out = new Map<string, RatingSignal>();
  const offer = (symbol: string, s: RatingSignal) => {
    const have = out.get(symbol);
    if (!have || setupScore(s) > setupScore(have)) out.set(symbol, s);
  };
  for (const r of impulses) if (r.state === "active") offer(r.symbol, { kind: "impulse5m", side: r.side });
  for (const r of breakouts) {
    if (r.state === "failed" || r.state === "expired") continue;
    offer(r.symbol, { kind: "breakout15m", side: r.side, state: r.state, strength: r.strength });
  }
  return out;
}

function signalBadge(s: RatingSignal): ScalpRatingRow["signal"] {
  return s.kind === "impulse5m" ? { kind: s.kind } : { kind: s.kind, state: s.state, strength: s.strength };
}

const SETUP_LABEL = { confirmed: "Подтверждён", breaking: "Пробой", preparing: "Готовится" } as const;

/** The three «почему» chips: the components with the most points, each as its feature («ER 0.62», «RVOL 2.4×»). */
export function reasons(s: Score, f: RatingFeaturesWire, signal: RatingSignal | null): string[] {
  const label = (k: ComponentKey): string | null => {
    switch (k) {
      case "eff": return f.er12 === null ? null : `ER ${f.er12.toFixed(2)}`;
      case "cost": return f.spreadBps === null ? null : `спред ${f.spreadBps.toFixed(1)} bps`;
      case "act": return f.rvolTod1h === null ? null : `RVOL ${f.rvolTod1h.toFixed(1)}×`;
      case "setup":
        if (!signal) return null;
        return signal.kind === "impulse5m" ? "Импульс" : `${SETUP_LABEL[signal.state]} ${Math.round(signal.strength)}`;
      case "liq": return `оборот ${formatTurnover(f.quoteVol24h)}`;
      case "vol": return f.natr5 === null ? null : `NATR ${f.natr5.toFixed(2)}%`;
      case "flow": return f.oiChg1h === null ? null : `OI ${f.oiChg1h > 0 ? "+" : ""}${f.oiChg1h.toFixed(1)}%`;
      case "ind": return f.rs === null ? null : `RS ${f.rs > 0 ? "+" : ""}${f.rs.toFixed(1)}%`;
    }
  };
  return (Object.entries(s.points) as [ComponentKey, number][])
    .filter(([, p]) => p > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => label(k))
    .filter((x): x is string => x !== null)
    .slice(0, 3);
}

export function formatTurnover(usdt: number): string {
  return usdt >= 1e9 ? `${(usdt / 1e9).toFixed(1)}B` : `${Math.round(usdt / 1e6)}M`;
}

function finite(x: number | null | undefined): number | null {
  return x === null || x === undefined || !Number.isFinite(x) ? null : x;
}

function round(x: number | null, digits: number): number | null {
  if (x === null || !Number.isFinite(x)) return null;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

function roundAll<K extends string>(o: Partial<Record<K, number>>, digits: number): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  for (const [k, v] of Object.entries(o) as [K, number][]) {
    const r = round(v, digits);
    if (r !== null) out[k] = r; // a non-finite value would make the browser drop the whole event
  }
  return out;
}
