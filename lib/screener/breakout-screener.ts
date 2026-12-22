import { DEFAULTS } from "@/config/defaults";
import type { SymbolInfo } from "@/lib/exchange/binance/symbols";
import { klineStreamName, parseKlineEvent } from "@/lib/exchange/binance/kline-stream";
import { klinesWeight } from "@/lib/exchange/binance/klines";
import { consoleLogger, type Logger } from "@/lib/log";
import { periodLevels, periodStart } from "@/lib/levels/period";
import { buildZones, countConfluences, zoneStrength, type ScoredZone } from "@/lib/levels/zones";
import type { HtfLevels } from "@/lib/reversal/exhaustion";
import type { Candle, HtfTF, TF } from "@/lib/types";
import { BINANCE_PROTOCOL, type WsManager, type WsProtocol } from "@/lib/ws/ws-manager";
import { BreakoutTracker, breakoutContext, candleRvol, TF15_MS, type BreakoutContext, type BreakoutEvent } from "./breakout";
import { CandleSeries } from "./candle-series";
import { breakoutRow, type BreakoutRow, type WarmupStatus } from "./events";
import { z } from "zod";
import { WarmupQueue } from "./warmup";

const UNIVERSE = DEFAULTS.screener.universe;
const BREAKOUT = DEFAULTS.screener.breakout;
const LIMITS = DEFAULTS.warmup.limits;
const TF5_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
// PRD §5 step 6: after a reconnect the last 50 candles close the hole
const REPAIR_LIMIT = DEFAULTS.ws.resyncCandles + 1;

/** The two kline connections of PRD §10.3: one route per timeframe, both on Binance's `/market`. */
export type KlineRoute = "kline15m" | "kline5m";

/**
 * Both kline connections go to Binance's `/market` route (PRD §10.3): the route names only split the streams
 * over two sockets. SUBSCRIBE in batches of 200 streams, at least 150 ms apart.
 */
export const KLINE_PROTOCOL: WsProtocol = {
  ...BINANCE_PROTOCOL,
  url: (baseUrl) => `${baseUrl.replace(/\/$/, "")}/market/ws`,
  subscribeChunk: DEFAULTS.screener.klines.subscribeChunk,
  commandGapMs: DEFAULTS.screener.klines.subscribeGapMs,
};

export interface BreakoutScreenerOptions {
  /** A manager whose routes `kline15m` / `kline5m` are each one `/market` connection. */
  ws: WsManager<KlineRoute>;
  /** `klines?symbol&interval&limit` through the shared REST limiter. */
  loadKlines: (symbol: string, tf: TF | HtfTF, limit: number) => Promise<Candle[]>;
  /** ΔOI over 45 minutes in percent (Bybit), null = unknown. */
  oiChange45m?: (symbol: string) => number | null;
  /** For the warm-up pace and its log. */
  weightLimit: () => number;
  usedWeight1m: () => number;
  /** Journal lines of the Breakout Signals still open (newest line of each), read once at start. */
  loadOpen?: (sinceTs: number) => { payload: unknown }[];
  log?: Logger;
}

const memoSchema = z.object({
  atr: z.number(), breakCandleT: z.number().nullable(), confirmedAt: z.number().nullable(),
  confirmRvol: z.number().nullable(), failedAt: z.number().nullable(), seenClosedT: z.number(),
});
const openSignal = breakoutRow.extend({ memo: memoSchema });

interface SymbolData {
  m15: CandleSeries;
  m5: CandleSeries;
  /** Context of the closed 15m candles, rebuilt when they change. */
  ctx: BreakoutContext | null;
  ctxVersion: number;
  /** HTF Zones of `levels.breakout.htf` with their strength, for the Breakout Strength ±5 and the Reversal Setups, and
   * the previous period's High and Low; built from the candles loaded once per HTF period (`periodT` = open time of the
   * period they were loaded in). */
  htf: { periodT: number; levels: HtfLevels } | null;
  /** A failed HTF load is tried again from this time on (exchange ms). */
  zonesRetryAt: number;
}

const ZONES = DEFAULTS.levels.breakout;
/** Warm-up key of a symbol's HTF candle load, kept apart from its 15m / 5m warm-up. */
const zonesKey = (symbol: string) => `${symbol}@${ZONES.htf}`;
const symbolOfKey = (key: string) => key.split("@")[0];

/**
 * Breakout 15m over the Universe (PRD §10.1, §10.3): picks the Universe from the list and the live turnover,
 * keeps 200 closed 15m and 300 closed 5m candles per symbol (warm-up by REST, then `kline_15m` / `kline_5m`),
 * and runs the Breakout state machine once a second for the symbols that are warm. Owned by the screener
 * engine, which feeds it the clock, the list, turnovers and prices. Focus symbols outside the Universe get the candles
 * too, for the Reversal Setups, but no Breakout.
 */
export class BreakoutScreener {
  private readonly data = new Map<string, SymbolData>();
  private universe = new Set<string>();
  /** Listed symbols in Focus. */
  private followed: ReadonlySet<string> = new Set();
  /** Symbols that left the Universe and Focus → when; their candles stay for `keepDroppedMin`. */
  private readonly dropped = new Map<string, number>();
  private readonly tracker = new BreakoutTracker();
  private readonly warmupQueue: WarmupQueue;
  private universeAt = -Infinity;
  private topicsKey = "";
  private unsubscribers: (() => void)[] = [];
  private readonly log: Logger;
  private started = false;
  /** Exchange time of the latest tick: background loads stamp their results and retries with it. */
  private nowMs = 0;

  constructor(private readonly opts: BreakoutScreenerOptions) {
    this.log = opts.log ?? consoleLogger;
    this.warmupQueue = new WarmupQueue({ weightLimit: opts.weightLimit, usedWeight1m: opts.usedWeight1m, log: this.log });
  }

  /** `nowMs`: exchange time, for taking back the Signals that were open before a restart. */
  start(nowMs = Date.now()): void {
    if (this.started) return;
    this.started = true;
    this.restoreOpen(nowMs);
  }

  /** The Signals that were open when the server stopped come back with their id and state (no second `raised`). */
  private restoreOpen(nowMs: number): void {
    if (!this.opts.loadOpen) return;
    try {
      const items = this.opts.loadOpen(nowMs - BREAKOUT.restoreLookbackMin * 60_000)
        .map((line) => openSignal.safeParse(line.payload))
        .filter((r) => r.success)
        .map(({ data: { memo, ...row } }) => ({ row, memo }));
      this.tracker.restore(items, nowMs, BREAKOUT.restoreWaitMin * 60_000);
      if (items.length > 0) this.log.info("breakout: open Signals taken back from the journal", { count: items.length });
    } catch (error) {
      this.log.warn("breakout: journal unreadable, open Signals not taken back", { error: String(error) });
    }
  }

  stop(): void {
    this.started = false;
    this.warmupQueue.stop();
    for (const off of this.unsubscribers) off();
    this.unsubscribers = [];
    this.topicsKey = "";
    this.universeAt = -Infinity;
  }

  /** The Universe now. */
  members(): ReadonlySet<string> {
    return this.universe;
  }

  warmup(): WarmupStatus {
    let ready = 0;
    for (const symbol of this.universe) if (this.isWarm(symbol)) ready++;
    return { ready, total: this.universe.size };
  }

  rows(): BreakoutRow[] {
    return this.tracker.rows();
  }

  /** Closed 5m candles of a warm Universe symbol (oldest first), for the Scalp Rating; null while it warms up. */
  closed5m(symbol: string): readonly Candle[] | null {
    return this.universe.has(symbol) && this.isWarm(symbol) ? this.data.get(symbol)!.m5.closed() : null;
  }

  /** 5m candles of any tracked symbol, Focus included, as soon as they are in; null before that and during a gap. */
  candles5m(symbol: string): { closed: readonly Candle[]; forming: Candle | null } | null {
    const m5 = this.data.get(symbol)?.m5;
    return m5?.need() === "none" ? { closed: m5.closed(), forming: m5.forming() } : null;
  }

  /** The daily zones, High and Low of a tracked symbol; null until they are loaded. */
  htfLevels(symbol: string): HtfLevels | null {
    return this.data.get(symbol)?.htf?.levels ?? null;
  }

  /** The listed Focus symbols: from the next `refreshUniverse` on they have candles, in the Universe or not. */
  follow(symbols: ReadonlySet<string>): void {
    this.followed = symbols;
  }

  /**
   * Background REST work of a tracked symbol (the rating's daily 1h candles) on the warm-up queue, behind every
   * warm-up job. The key starts with `SYMBOL@`, so the job leaves with the symbol. False when it is already queued.
   */
  schedule(job: { key: string; weight: number; run: () => Promise<void> }): boolean {
    if (!this.started || !this.data.has(symbolOfKey(job.key)) || this.warmupQueue.has(job.key)) return false;
    this.warmupQueue.add([{
      symbol: job.key, weight: job.weight, low: true,
      run: async () => {
        await job.run();
        return true;
      },
    }]);
    return true;
  }

  /** RVOL of the forming 5m candle (projected), for the Impulse tab; null outside the warm Universe data. */
  rvol5m(symbol: string, nowMs: number): number | null {
    const d = this.data.get(symbol);
    const forming = d?.m5.forming();
    if (!d || !forming || !d.m5.isSeeded()) return null;
    const value = candleRvol(forming, d.m5.closed().slice(-DEFAULTS.screener.breakout.rvolPeriod).map((c) => c.qv), nowMs, TF5_MS);
    return value === null ? null : Math.round(value * 100) / 100;
  }

  /**
   * Universe membership from the list and the 24h turnovers (PRD §10.1), at most every `universe.refreshSec`
   * unless `force` or a followed symbol has no candles yet: TRADING USDT-M crypto perpetuals (the list), turnover ≥ 20M,
   * listed ≥ 3 days.
   */
  refreshUniverse(listed: readonly SymbolInfo[], turnover: (symbol: string) => number, nowMs: number, force = false): void {
    const isNew = [...this.followed].some((symbol) => !this.data.has(symbol));
    if (!this.started || (!force && !isNew && nowMs - this.universeAt < UNIVERSE.refreshSec * 1000)) return;
    this.universeAt = nowMs;
    const next = new Set<string>();
    for (const s of listed) {
      if (turnover(s.symbol) < UNIVERSE.minQuoteVol24h) continue;
      if (s.onboardDate !== undefined && nowMs - s.onboardDate < UNIVERSE.minListingDays * DAY_MS) continue;
      next.add(s.symbol);
    }
    const wanted = new Set([...next, ...this.followed]);
    for (const symbol of this.data.keys()) if (!wanted.has(symbol) && !this.dropped.has(symbol)) this.dropped.set(symbol, nowMs);
    for (const symbol of wanted) this.dropped.delete(symbol);
    for (const [symbol, at] of this.dropped) {
      if (nowMs - at >= UNIVERSE.keepDroppedMin * 60_000) {
        this.dropped.delete(symbol);
        this.data.delete(symbol);
      }
    }
    this.universe = next;
    const tracked = [...wanted, ...this.dropped.keys()];
    for (const symbol of tracked) if (!this.data.has(symbol)) this.data.set(symbol, this.emptyData());
    this.resubscribe(tracked.sort());
    this.warmupQueue.retain((key) => this.data.has(symbolOfKey(key)));
    this.queueWarmup(turnover);
  }

  /** One second: the state machine for every warm Universe symbol; rows of symbols that left end. */
  tick(nowMs: number, priceOf: (symbol: string) => number | null): BreakoutEvent[] {
    this.nowMs = nowMs;
    const events: BreakoutEvent[] = [];
    const withRows = new Set(this.tracker.symbols());
    for (const symbol of this.universe) {
      this.queueZones(symbol, nowMs);
      const input = this.input(symbol, nowMs, priceOf(symbol));
      // a symbol that went cold (a gap, a failed reload) ends its rows: they must not freeze on old numbers
      if (input || withRows.has(symbol)) events.push(...this.tracker.step(symbol, input, nowMs));
    }
    for (const symbol of this.followed) if (!this.universe.has(symbol)) this.queueZones(symbol, nowMs);
    for (const symbol of withRows) {
      if (!this.universe.has(symbol)) events.push(...this.tracker.step(symbol, null, nowMs));
    }
    return events;
  }

  private emptyData(): SymbolData {
    return { m15: new CandleSeries(TF15_MS, LIMITS["15m"]), m5: new CandleSeries(TF5_MS, LIMITS["5m"]), ctx: null, ctxVersion: -1, htf: null, zonesRetryAt: 0 };
  }

  private isWarm(symbol: string): boolean {
    const d = this.data.get(symbol);
    return d !== undefined && d.m15.warm(LIMITS["15m"]) && d.m5.warm(LIMITS["5m"]);
  }

  private input(symbol: string, nowMs: number, livePrice: number | null) {
    if (!this.isWarm(symbol)) return null;
    const d = this.data.get(symbol)!;
    if (d.ctxVersion !== d.m15.version) {
      d.ctx = breakoutContext(d.m15.closed());
      d.ctxVersion = d.m15.version;
    }
    const ctx = d.ctx;
    if (!ctx) return null;
    const forming = d.m15.forming();
    const price = forming && forming.t > ctx.t ? forming.c : livePrice;
    if (price === null) return null;
    const closed = d.m15.closed();
    const last = closed.at(-1)!;
    const n = DEFAULTS.screener.breakout.rvolPeriod;
    const formingRvol = forming && forming.t > ctx.t ? candleRvol(forming, ctx.volumes.slice(-n), nowMs) : null;
    return {
      ctx,
      forming: forming && forming.t > ctx.t ? forming : null,
      price,
      rvol: formingRvol,
      lastClosed: { candle: last, rvol: candleRvol(last, closed.slice(-n - 1, -1).map((c) => c.qv), nowMs) },
      oiChg3Pct: this.oi(symbol),
      zones: d.htf?.levels.zones ?? null,
    };
  }

  /**
   * The HTF Zones of a warm symbol are loaded once per HTF period, `reloadDelaySec` after it opens (the closing kline
   * is final by then), after the symbol's own warm-up: `klines?interval=1d&limit=365` (weight 2) through the warm-up
   * queue, so they share its pace.
   */
  private queueZones(symbol: string, nowMs: number): void {
    const d = this.data.get(symbol);
    if (!d || !this.isWarm(symbol) || this.warmupQueue.has(zonesKey(symbol)) || this.warmupQueue.has(symbol)) return;
    const periodOf = (t: number) => periodStart(ZONES.htf, t - ZONES.reloadDelaySec * 1000);
    if ((d.htf && d.htf.periodT >= periodOf(nowMs)) || nowMs < d.zonesRetryAt) return;
    const limit = DEFAULTS.levels.historyBars[ZONES.htf];
    this.warmupQueue.add([{
      symbol: zonesKey(symbol),
      weight: klinesWeight(limit),
      low: true,
      // never fails in the queue's eyes: its retry would race this check every second; a failure waits retrySec here
      run: async () => {
        // stamped when the request goes out: the queue may have held the job for minutes, across a period boundary
        const at = Math.max(nowMs, this.nowMs);
        try {
          const candles = await this.opts.loadKlines(symbol, ZONES.htf, limit);
          const target = this.data.get(symbol);
          if (target) target.htf = { periodT: periodOf(at), levels: htfLevels(candles, ZONES.htf, at) };
        } catch (error) {
          const target = this.data.get(symbol);
          if (target) target.zonesRetryAt = Math.max(nowMs, this.nowMs) + ZONES.retrySec * 1000;
          this.log.info("breakout: HTF zones not loaded, the Breakout Strength goes without them", { symbol, error: String(error) });
        }
        return true;
      },
    }]);
  }

  private oi(symbol: string): number | null {
    try {
      const v = this.opts.oiChange45m?.(symbol) ?? null;
      return v === null || !Number.isFinite(v) ? null : v;
    } catch {
      return null;
    }
  }

  /** Cold symbols go to the warm-up, largest turnover first. */
  private queueWarmup(turnover: (symbol: string) => number): void {
    const cold = [...this.data.keys()]
      .filter((symbol) => this.data.get(symbol)!.m15.need() !== "none" || this.data.get(symbol)!.m5.need() !== "none")
      .filter((symbol) => !this.warmupQueue.has(symbol))
      .sort((a, b) => turnover(b) - turnover(a) || a.localeCompare(b));
    this.warmupQueue.add(cold.map((symbol) => this.job(symbol)));
  }

  /**
   * The REST work of one symbol: the full history of a series that has none (15m `limit=201`, 5m `limit=301`:
   * one more than the closed candles needed, the last row is the forming one), or a short page that fills a
   * gap after a reconnect (PRD §5 step 6). Fails (and is retried) when a series is still not usable at the end,
   * e.g. a new gap appeared while it was loading.
   */
  private job(symbol: string) {
    const weightOf = (s: CandleSeries | undefined, full: number) =>
      s?.need() === "repair" ? klinesWeight(REPAIR_LIMIT) : s?.need() === "none" ? 0 : klinesWeight(full);
    const d0 = this.data.get(symbol);
    return {
      symbol,
      weight: Math.max(1, weightOf(d0?.m15, LIMITS["15m"] + 1) + weightOf(d0?.m5, LIMITS["5m"] + 1)),
      run: async () => {
        const d = this.data.get(symbol);
        if (!d) return true; // left the Universe meanwhile
        await this.load(symbol, "15m", d.m15, LIMITS["15m"] + 1);
        await this.load(symbol, "5m", d.m5, LIMITS["5m"] + 1);
        return d.m15.need() === "none" && d.m5.need() === "none";
      },
    };
  }

  private async load(symbol: string, tf: TF, series: CandleSeries, fullLimit: number): Promise<void> {
    if (series.need() === "repair" && series.repair(await this.opts.loadKlines(symbol, tf, REPAIR_LIMIT))) return;
    if (series.need() === "full") series.seed(await this.opts.loadKlines(symbol, tf, fullLimit));
  }

  /** The kline streams of every tracked symbol on their two connections; the new set goes first, then the old one is let go. */
  private resubscribe(symbols: string[]): void {
    const key = symbols.join(",");
    if (key === this.topicsKey) return;
    this.topicsKey = key;
    const previous = this.unsubscribers;
    this.unsubscribers = [
      this.opts.ws.subscribe("kline15m", symbols.map((s) => klineStreamName(s, "15m")), (m) => this.onKline(m)),
      this.opts.ws.subscribe("kline5m", symbols.map((s) => klineStreamName(s, "5m")), (m) => this.onKline(m)),
    ];
    for (const off of previous) off();
  }

  private onKline(message: unknown): void {
    const update = parseKlineEvent(message);
    if (!update) return;
    const d = this.data.get(update.symbol);
    if (!d) return;
    const series = update.tf === "15m" ? d.m15 : update.tf === "5m" ? d.m5 : null;
    if (!series) return;
    if (!series.apply(update.candle) && !this.warmupQueue.has(update.symbol)) {
      this.log.info("breakout: candle gap, loading the missing candles", { symbol: update.symbol, tf: update.tf });
      this.warmupQueue.add([this.job(update.symbol)]);
    }
  }
}

function htfLevels(candles: readonly Candle[], htf: HtfTF, nowMs: number): HtfLevels {
  const p = periodLevels(candles, htf, nowMs, DEFAULTS.levels.atrPeriod);
  return { zones: scoredZones(candles, htf, nowMs), ph: p?.ph ?? null, pl: p?.pl ?? null };
}

/**
 * Every live HTF Zone with its Zone Strength (PRD §5 Layer 2) as the screener knows it: the confluences are the
 * period levels of the same candles and round numbers (the naked POC and the Fib zone belong to a chart).
 */
export function scoredZones(candles: readonly Candle[], htf: HtfTF, nowMs: number): ScoredZone[] {
  const model = buildZones(candles.filter((k) => k.closed), htf, DEFAULTS.levels.atrPeriod);
  if (!model) return [];
  const p = periodLevels(candles, htf, nowMs, DEFAULTS.levels.atrPeriod);
  const prices = p ? [p.ph, p.pl, p.o, p.pm] : [];
  return model.zones.map((z) => ({ lo: z.lo, hi: z.hi, role: z.role, strength: zoneStrength(z, countConfluences(z, { periodLevels: prices })) }));
}
