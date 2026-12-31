import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import type { SymbolInfo } from "@/lib/exchange/binance/symbols";
import { parseMiniTickerFrame, type Ticker24h } from "@/lib/exchange/binance/tickers";
import { consoleLogger, type Logger } from "@/lib/log";
import type { WsManager } from "@/lib/ws/ws-manager";
import type { JournalEntry, JournalRow } from "@/lib/signals/journal";
import type { RatingContext, RatingEngine } from "@/lib/rating/rating-engine";
import type { RatingEvent } from "@/lib/rating/events";
import { hourTurnoverPerMin } from "@/lib/book/walls";
import type { InPlayEvent } from "@/lib/in-play/events";
import { inPlayRows } from "@/lib/in-play/in-play";
import type { WakingEvent, WakingRow } from "@/lib/waking/events";
import { WakingCoins, type WakingLookups, type WakingMarket, type WakingSources } from "@/lib/waking/waking";
import type { AlertFiring, AlertsEvent } from "@/lib/alerts/events";
import type { AlertWatcher } from "@/lib/alerts/watcher";
import type { TradeJournal } from "@/lib/trades/journal";
import { alertHint, breakoutHint, impulseHint } from "@/lib/hints/derived";
import { HintEngine, type HintStep } from "@/lib/hints/engine";
import type { HintEvent } from "@/lib/hints/events";
import { SERVER_RULES, type ServerHintContext } from "@/lib/hints/rules";
import { cascadeThreshold } from "@/lib/liquidations/cascade";
import type { LiquidationsEvent } from "@/lib/liquidations/events";
import type { LiquidationTracker } from "@/lib/liquidations/tracker";
import type { RatingSignal } from "@/lib/rating/score";
import type { ReversalEvent } from "@/lib/reversal/events";
import type { ReversalEngine, ReversalMarket, ReversalStep } from "@/lib/reversal/reversal-engine";
import type { Candle, Hint, HtfTF, Side, Signal } from "@/lib/types";
import type { BreakoutEvent } from "./breakout";
import type { BreakoutScreener } from "./breakout-screener";
import { impulseRow } from "./events";
import type { BreakoutRow, DiffEvent, HourMoveRow, ImpulseRow, SignalEvent, SnapshotEvent, TickerRow, TickersEvent, WarmupStatus } from "./events";
import { btcFallHint, BtcFallWatch, type FallMarket } from "./btc-fall";
import { hourMoveHint, HourMoveTracker } from "./hour-move";
import { ImpulseTracker, ImpulseWindow, impulseCondition, type ImpulseEvent, type ImpulseMode } from "./impulse";
import { minutePath, MINUTE_SPAN } from "./minute-path";
import { PriceRing } from "./price-ring";
import { PumpLevelWatch, PumpRise, type PumpRow } from "./pump-levels";
import { LevelRetestWatch, SlopingRetestWatch, type Retest } from "./retest";

export interface ScreenerEngineOptions {
  /** The server's WebSocket manager; the engine subscribes `!miniTicker@arr` on its `market` route. */
  ws: WsManager;
  /** Symbols of the list (TRADING USDT-M crypto perpetuals, not the GLOSSARY «Universe»), from the cached exchangeInfo. */
  loadListed: () => Promise<SymbolInfo[]>;
  /** `ticker/24hr` for all symbols: start-up numbers before the first stream frame. */
  loadTickers: () => Promise<Ticker24h[]>;
  /** Exchange time in ms (local clock plus the measured offset). */
  now: () => number;
  /** Impulse cold start (PRD §10.2): the last 1m klines of a symbol (`limit=6`); without it the buffer fills live. */
  loadColdStart?: (symbol: string) => Promise<Candle[]>;
  /** Appends to the `signals` journal (PRD §10.4); called at most once a second. */
  journal?: (entries: JournalEntry[]) => void;
  /** Lines of the Impulse Signals in the journal since a time, oldest first, read once at start (a restart must not raise them again). */
  loadImpulses?: (sinceTs: number) => Pick<JournalRow, "event" | "payload">[];
  /** Stores server Hints (the `hints` table, PRD §11.4); called at most once a second. */
  hintJournal?: (hints: readonly Hint[]) => void;
  /** Rule Hints raised since a time, from the `hints` table: a restart does not forget their cooldowns. */
  lastHints?: (sinceTs: number) => Pick<Hint, "ruleId" | "symbol" | "tf" | "ts">[];
  /** Hints of one rule since a time, from the `hints` table: H28 does not tell of the same level again after a restart. */
  hintsSince?: (ruleId: string, sinceTs: number) => Pick<Hint, "symbol" | "ts" | "payload">[];
  /** 4h candles of a coin that pumps, for H28 (PRD §10.9), and of the Universe for the Sloping Line retest; without it there is neither. */
  loadKlines?: (symbol: string, tf: HtfTF, limit: number) => Promise<Candle[]>;
  /** The last 62 candles of 1m of a coin, for H34 (PRD §10.2.2); without it there is none. */
  loadMinutes?: (symbol: string) => Promise<Candle[]>;
  /** Lines of the Breakout Signals in the journal since a time, read once at start: the confirmed ones are watched for a retest. */
  loadBreakouts?: (sinceTs: number) => Pick<JournalRow, "state" | "payload">[];
  /** Turnover of `hours` whole hours of a coin from `from` (a UTC midnight), for «Просыпаются» (PRD §10.11); null when it is not stored. Without it there is no such list. */
  hourlyTurnover?: WakingSources["hourly"];
  /** The 1m candles of one whole hour of a coin, for the same list: the busy hours of yesterday. */
  loadHourMinutes?: WakingSources["minutes"];
  /** What «Пампы» know of a coin, for the same list; null for one that is not on theirs, undefined until theirs is made. */
  pumpHabit?: WakingLookups["pumps"];
  /** Whether the broken 4h Sloping Lines are watched, read every second; without it they are not. */
  slopingRetests?: () => boolean;
  /** Funding per 8 h of a symbol in percent (H14); null when unknown. */
  funding8hPct?: (symbol: string) => number | null;
  /** Accounts long / short of a symbol (H14); null when unknown. */
  longShortRatio?: (symbol: string) => number | null;
  /** «Импульс» mode from the server settings, read every second. */
  impulseMode?: () => ImpulseMode;
  /** «Изменение OI за 15 мин» of a symbol in percent (Bybit, PRD §10.2); null when unknown, or older than `maxAgeMin`. */
  oiChange15m?: (symbol: string, maxAgeMin?: number) => number | null;
  /** Breakout 15m over the Universe (PRD §10.3); without it the engine runs the Impulse only. */
  breakout?: BreakoutScreener;
  /** Scalp Rating of the Universe (PRD §10.6); needs `breakout` for the Universe and its 5m candles. */
  rating?: RatingEngine;
  /** Reversal Setups of Focus and the Candidates (PRD §10.7); needs `breakout` for the 5m candles and the HTF levels. */
  reversal?: ReversalEngine;
  /** Focus (PRD §3): the symbols on the trader's charts, read every second. */
  focus?: () => string[];
  /** Liquidations of the whole market (PRD §8), summed per symbol, minute and side. */
  liquidations?: LiquidationTracker;
  /** Price Alerts (PRD §13.4), checked on every price frame. */
  alerts?: AlertWatcher;
  /** «Журнал»: it follows the recorded plans by the same prices. */
  trades?: Pick<TradeJournal, "start" | "stop" | "onPrices">;
  log?: Logger;
}

/** What the engine publishes; `/api/stream` turns each into an SSE event of the same name, but `retest` and `wokeUp`, which are for Telegram. */
export type EngineEvent =
  | { type: "tickers"; data: TickersEvent }
  | { type: "diff"; data: DiffEvent }
  | { type: "signal"; data: SignalEvent }
  | { type: "rating"; data: RatingEvent }
  | { type: "inPlay"; data: InPlayEvent }
  | { type: "waking"; data: WakingEvent }
  | { type: "wokeUp"; data: { ts: number; rows: WakingRow[] } }
  | { type: "reversal"; data: ReversalEvent }
  | { type: "liquidations"; data: LiquidationsEvent }
  | { type: "hint"; data: HintEvent }
  | { type: "alert"; data: AlertFiring }
  | { type: "retest"; data: { ts: number; retests: Retest[] } }
  | { type: "alerts"; data: AlertsEvent };

interface SymbolState {
  ring: PriceRing;
  /** Sliding-window min/max of the Impulse (PRD §10.2). */
  window: ImpulseWindow;
  /** The same over an hour (PRD §10.2.1). */
  hour: ImpulseWindow;
  /** Its rise for H28, also while its Impulse is a fall. */
  rise: PumpRise;
  /** The first price of each minute, as Bybit's OI samples are taken: H09 and H10 compare the two over the same 15 minutes. */
  minutes: PriceRing;
  last: number | null;
  /** When the price last came from the stream (exchange ms), for the rating's freshness filter; null = never. */
  tickAt: number | null;
  /** Event time of that tick: its 24h numbers are of this moment, and a frame can come in a later minute. */
  asOf: number;
  change24hPct: number;
  /** Extremes of the rolling 24 h; 0 until known. */
  high24h: number;
  low24h: number;
  quoteVolume24h: number;
  /** The row last sent to listeners, to emit only what changed. */
  emitted: TickerRow | null;
}

const CFG = DEFAULTS.screener;
/** What a journal line of a confirmed Breakout has to hold to be watched for a retest. */
const confirmedLine = z.object({
  id: z.string(), symbol: z.string(), side: z.enum(["long", "short"]), level: z.number(),
  memo: z.object({ atr: z.number().positive(), confirmedAt: z.number() }),
});
const IMPULSE = CFG.impulse;
const OI_MIN = DEFAULTS.bybit.oiChangeMin;
const BTC = DEFAULTS.rating.benchmark;
const BTC_MIN = DEFAULTS.reversal.btc.minutes;
const MIN_MS = 60_000;
const DAY_MIN = 1440;
// The usual second or so on the way is not worth moving the windows for
const PRICE_LAG_MS = 2000;
const PRICE_GAP_MS = DEFAULTS.hints.priceGapSec * 1000;
/** The same error of «Просыпаются» after a longer time than this belongs to another outage, and is logged again. */
const OUTAGE_OVER_MS = 5 * MIN_MS;
// Cold-start requests in flight at once; the REST limiter paces them anyway
const COLD_START_CONCURRENCY = 4;

const round = (x: number, decimals: number) => {
  const f = 10 ** decimals;
  return Math.round(x * f) / f;
};

const sameRow = (a: TickerRow | null, b: TickerRow) =>
  a !== null &&
  a.last === b.last &&
  a.change5mPct === b.change5mPct &&
  a.change24hPct === b.change24hPct &&
  a.quoteVolume24h === b.quoteVolume24h;

/**
 * The server contour's heart (PRD §3): one `!miniTicker@arr` subscription for the whole market, a
 * per-second price ring per symbol, and a once-a-second `tickers` event with the rows that changed.
 * Later tickets hang the Impulse, Breakout and rating on the same buffers.
 */
export class ScreenerEngine {
  private readonly states = new Map<string, SymbolState>();
  private listed: Set<string> | null = null;
  private listedInfo: SymbolInfo[] = [];
  private tickSizes = new Map<string, string>();
  /** Set when the list or the turnovers were (re)loaded: the Universe is recomputed at the next tick. */
  private universeDirty = false;
  private readonly listeners = new Set<(event: EngineEvent) => void>();
  private readonly impulses = new ImpulseTracker();
  /** The Impulse row of each symbol as last sent, to put only changes into `diff`. */
  private readonly emittedImpulses = new Map<string, string>();
  private readonly hourMoves = new HourMoveTracker();
  private readonly emittedHourMoves = new Map<string, string>();
  /** The same for Breakout rows, by `SYMBOL:side`. */
  private readonly emittedBreakouts = new Map<string, string>();
  /** When the last `!miniTicker@arr` frame came (exchange ms), and when the last gap between two of them ended. */
  private frameAt = -Infinity;
  private gapEndedAt = -Infinity;
  /** The times without prices since the start, oldest first. */
  private gaps: { from: number; to: number }[] = [];
  /** The newest second of the price windows (`priceSec`). */
  private pricesUpTo = -Infinity;
  /** The page is told that the prices are late. */
  private pricesLate = false;
  private hintsFailing = false;
  private inPlay: InPlayEvent | null = null;
  private readonly wakingCoins: WakingCoins | null;
  private waking: WakingEvent | null = null;
  /** When each error of this list came last, by its text without the coin. */
  private readonly wakingErrors = new Map<string, number>();
  /** When the 24h turnovers were last sampled, to see that some minutes were missed. */
  private wakingSampledAt = -Infinity;
  private readonly hintRules = new HintEngine(SERVER_RULES);
  private readonly pumpLevels: PumpLevelWatch | null;
  private readonly btcFalls: BtcFallWatch | null;
  private readonly levelRetests = new LevelRetestWatch();
  private readonly slopingWatch: SlopingRetestWatch | null;
  private emittedWarmup = JSON.stringify({ ready: 0, total: 0 });
  private tickers24hLoaded = false;
  private tickers24hAt = Infinity;
  private coldStarted = false;
  private readonly log: Logger;
  private started = false;
  private unsubscribe: (() => void) | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private listedTimer: ReturnType<typeof setTimeout> | null = null;
  private tickersTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: ScreenerEngineOptions) {
    this.log = opts.log ?? consoleLogger;
    this.pumpLevels = opts.loadKlines ? new PumpLevelWatch({ loadKlines: opts.loadKlines, now: opts.now, log: this.log }) : null;
    this.btcFalls = opts.loadMinutes ? new BtcFallWatch({
      loadMinutes: opts.loadMinutes, log: this.log,
      onFalls: (falls) => {
        if (!this.started) return;
        const ts = this.opts.now();
        this.publishHints(ts, falls.map((fall) => btcFallHint(fall, ts, this.tickSizes.get(fall.symbol))), []);
      },
    }) : null;
    this.wakingCoins = opts.hourlyTurnover ? new WakingCoins({
      hourly: opts.hourlyTurnover, lastHour: opts.loadColdStart, minutes: opts.loadHourMinutes,
      now: (symbol) => { const { quoteVolume24h, asOf } = this.state(symbol); return { ts: opts.now(), quoteVolume24h, asOf }; },
      onError: (error, symbol) => this.wakingFailed(error, symbol),
    }) : null;
    this.slopingWatch = opts.loadKlines && opts.slopingRetests ? new SlopingRetestWatch({ loadKlines: opts.loadKlines, now: opts.now, log: this.log }) : null;
    // a plan cancelled by a trade does not wait for the next second
    opts.reversal?.listen((step) => this.publishHints(step.event.ts, this.publishReversal(step), []));
    opts.alerts?.listen({
      onChanged: () => this.publish({ type: "alerts", data: { ts: this.opts.now(), alerts: opts.alerts!.list() } }),
      // at once, not at the next tick: the frame it was seen in may already be a second behind the crossing
      onFired: (firing) => {
        this.publish({ type: "alert", data: firing });
        this.publishHints(firing.ts, [alertHint(firing)], []);
      },
    });
  }

  /** Idempotent: the first call opens the stream and starts the loops, later calls do nothing. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.restoreHints();
    this.restoreImpulses();
    this.restoreBreakoutRetests();
    this.unsubscribe = this.opts.ws.subscribe("market", ["!miniTicker@arr"], (message) => this.onFrame(message));
    this.tickTimer = setInterval(() => this.tick(), DEFAULTS.stream.tickersMs);
    this.opts.breakout?.start(this.opts.now());
    if (this.opts.breakout) this.opts.rating?.start();
    if (this.opts.breakout) this.opts.reversal?.start();
    this.opts.liquidations?.start();
    this.opts.alerts?.start();
    this.opts.trades?.start();
    void this.refreshListed();
    void this.seedTickers();
    this.log.info("screener: started");
  }

  stop(): void {
    if (this.started) this.opts.liquidations?.tick(this.opts.now()); // writes what came since the last second
    this.started = false;
    this.coldStarted = false; // a later start fills the buffer again
    this.opts.breakout?.stop();
    this.opts.rating?.stop();
    this.opts.reversal?.stop();
    this.opts.liquidations?.stop();
    this.opts.alerts?.stop();
    this.opts.trades?.stop();
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const timer of [this.listedTimer, this.tickersTimer]) if (timer) clearTimeout(timer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.listedTimer = this.tickersTimer = this.tickTimer = null;
  }

  /** «Монеты в игре» of now. */
  inPlaySymbols(): string[] {
    return this.inPlay?.rows.map((r) => r.symbol) ?? [];
  }

  /** β to BTC by coin, of the last rating. */
  betas(): Readonly<Record<string, number>> {
    return this.opts.rating?.latest()?.betas ?? {};
  }

  /** Every row of the list and every Signal row as of now (the SSE `snapshot`). */
  snapshot(): SnapshotEvent {
    const ts = this.opts.now();
    const sec = this.priceSec(ts);
    const tickers: TickerRow[] = [];
    for (const [symbol, state] of this.states) {
      const row = this.rowOf(symbol, state, sec);
      if (row) tickers.push(row);
    }
    return {
      ts, tickers, ...this.late(), impulses: this.impulseRows(ts), hourMoves: this.hourMoveRows(), breakouts: this.breakoutRows(), warmup: this.warmupStatus(),
      rating: this.opts.rating?.latest() ?? null, inPlay: this.inPlay, waking: this.waking, reversals: this.opts.reversal?.rows() ?? [],
      endedPlans: this.opts.reversal?.endedPlans() ?? [], ...this.alertsSnapshot(),
    };
  }

  /** A page has to know when the prices, and with them the Signals and the alerts, are late (PRD §15). */
  private late(): Pick<TickersEvent, "lateMs"> {
    const { maxSec, clearSec } = DEFAULTS.ws.lag;
    const ageMs = this.opts.ws.dataAgeMs("market");
    this.pricesLate = ageMs !== null && ageMs > (this.pricesLate ? clearSec : maxSec) * 1000;
    return ageMs !== null && this.pricesLate ? { lateMs: ageMs } : {};
  }

  /**
   * The second the prices of now belong to in the windows of the 5-minute moves. Late prices are put where they were: else the
   * jump to fresh ones, when a late connection is replaced, would be a move of minutes within one second. It never goes back.
   */
  private priceSec(ts: number): number {
    const lagMs = this.opts.ws.lagMs("market") ?? 0;
    return Math.max(this.pricesUpTo, Math.floor((lagMs > PRICE_LAG_MS ? ts - lagMs : ts) / 1000));
  }

  private alertsSnapshot(): Pick<SnapshotEvent, "alerts" | "firings"> {
    const { alerts } = this.opts;
    try {
      return { alerts: alerts?.list() ?? [], firings: alerts?.recentFirings() ?? [] };
    } catch (error) {
      this.log.warn("screener: alerts unreadable", { error: String(error) });
      return { alerts: [], firings: [] };
    }
  }

  /** Every event the engine publishes (`tickers` once a second, `diff` and `signal` when there are any). */
  onEvent(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called once a second with the rows that changed; returns the unsubscribe function. */
  onTickers(listener: (event: TickersEvent) => void): () => void {
    return this.onEvent((event) => {
      if (event.type === "tickers") listener(event.data);
    });
  }

  stats(): { started: boolean; symbols: number; gaps: { from: number; to: number }[] } {
    return { started: this.started, symbols: this.listed?.size ?? 0, gaps: this.gaps };
  }

  /** Whether the symbol is in the list (a TRADING USDT-M crypto perpetual), e.g. to check a reported Focus. */
  isListed(symbol: string): boolean {
    return this.listed?.has(symbol) ?? false;
  }

  /**
   * Candidates (PRD §10.1, GLOSSARY): Universe symbols with an active Signal in any state, i.e. a row in the
   * «Импульс» or «Пробой» tables (an Impulse in its grey tail and a «Ложный пробой» still on show count), and the first
   * `candidates.topSr` of the last Scalp Rating. A symbol drops out with its last row or its place in the top. Sorted
   * for a stable `/api/health`.
   */
  candidates(): string[] {
    const universe = this.opts.breakout?.members();
    if (!universe) return [];
    const out = new Set<string>();
    for (const row of this.impulses.rows()) if (universe.has(row.symbol)) out.add(row.symbol);
    for (const row of this.breakoutRows()) if (universe.has(row.symbol)) out.add(row.symbol);
    const top = this.opts.rating?.latest()?.rows ?? [];
    for (const row of top.slice(0, DEFAULTS.candidates.topSr)) if (universe.has(row.symbol)) out.add(row.symbol);
    return [...out].sort();
  }

  private state(symbol: string): SymbolState {
    let state = this.states.get(symbol);
    if (!state) {
      state = { ring: new PriceRing(CFG.priceBufferSec), window: new ImpulseWindow(), hour: new ImpulseWindow(CFG.hourMove.windowSec), rise: new PumpRise(), minutes: new PriceRing(Math.max(OI_MIN, BTC_MIN) + 2), last: null, tickAt: null, asOf: 0, change24hPct: 0, high24h: 0, low24h: 0, quoteVolume24h: 0, emitted: null };
      this.states.set(symbol, state);
    }
    return state;
  }

  private onFrame(message: unknown): void {
    const items = parseMiniTickerFrame(message);
    if (!items) return;
    const now = this.opts.now();
    if (this.frameAt !== -Infinity && now - this.frameAt > PRICE_GAP_MS) {
      this.gapEndedAt = now;
      this.gaps = [...this.gaps, { from: this.frameAt, to: now }].slice(-CFG.gapsKept);
    }
    this.frameAt = now;
    for (const t of items) {
      const state = this.state(t.symbol);
      state.last = t.last;
      state.tickAt = now;
      state.asOf = t.ts;
      state.change24hPct = t.open24h === 0 ? 0 : (t.last / t.open24h - 1) * 100;
      state.high24h = t.high24h;
      state.low24h = t.low24h;
      state.quoteVolume24h = t.quoteVolume24h;
    }
    this.opts.alerts?.onPrices(items);
    this.opts.trades?.onPrices(items);
    if (this.opts.reversal) for (const t of items) this.opts.reversal.onPrice(t.symbol, t.last);
  }

  /** The row of a symbol, or null when it is not in the list yet (no symbol list yet, not listed, no price). */
  private rowOf(symbol: string, state: SymbolState, sec: number): TickerRow | null {
    if (!this.listed?.has(symbol) || state.last === null) return null;
    const change5m = state.ring.changePct(sec, CFG.change5mSec);
    return {
      symbol,
      last: state.last,
      change5mPct: change5m === null ? null : round(change5m, 3),
      change24hPct: round(state.change24hPct, 3),
      quoteVolume24h: Math.round(state.quoteVolume24h),
    };
  }

  /** Once a second: record every price in its ring (unchanged symbols carry over) and publish the changed rows. */
  private tick(): void {
    const ts = this.opts.now();
    const sec = this.priceSec(ts);
    this.pricesUpTo = sec;
    const mode = this.impulseMode();
    const changed: TickerRow[] = [];
    const impulseEvents: ImpulseEvent[] = [];
    for (const [symbol, state] of this.states) {
      // TradFi, stablecoins and quarterlies are in the feed but not in the list: no history for them
      if (state.last === null || !this.listed?.has(symbol)) continue;
      state.ring.push(sec, state.last);
      state.window.push(sec, state.last);
      state.hour.push(sec, state.last);
      state.minutes.backfill(Math.floor(ts / MIN_MS), state.last); // keeps the minute's first price
      const row = this.rowOf(symbol, state, sec);
      if (row && !sameRow(state.emitted, row)) {
        state.emitted = row;
        changed.push(row);
      }
      impulseEvents.push(...this.impulseStep(symbol, state, sec, ts, mode));
    }
    // A symbol that dropped out of the list (delisted) lets its Signal run out like any other, and its
    // repeat-rule memory is forgotten in time; so does one taken back from the journal that has no price yet
    for (const symbol of this.impulses.symbols()) {
      if (!this.listed?.has(symbol) || (this.states.get(symbol)?.last ?? null) === null) impulseEvents.push(...this.impulses.step(symbol, null, null, ts));
    }
    const hourMoves = this.hourMoveStep(ts, impulseEvents);
    const focus = this.focus();
    const breakoutEvents = this.breakoutStep(ts, focus);
    // Sent every second even when nothing changed: a heartbeat with a fresh `ts` (PRD §10.5)
    this.publish({ type: "tickers", data: { ts, tickers: changed, ...this.late() } });
    const derived = [...this.publishSignals(ts, impulseEvents, breakoutEvents), ...hourMoves];
    // before the rating: a Trigger of this second already turns its symbol's side
    derived.push(...this.reversalStep(ts, focus));
    derived.push(...this.pumpLevelStep(ts));
    this.btcFallStep(ts, sec);
    this.retestStep(ts);
    this.ratingStep(ts);
    this.inPlayStep(ts);
    this.wakingStep(ts);
    const liquidations = this.opts.liquidations?.tick(ts);
    if (liquidations) this.publish({ type: "liquidations", data: liquidations });
    // after the `diff`: the page already has the Signal row a derived Hint speaks of
    const { raised, ended } = this.hintStep(ts, sec);
    this.publishHints(ts, [...derived, ...raised], ended);
  }

  /** Listed symbols on the trader's charts. */
  private focus(): ReadonlySet<string> {
    try {
      return new Set((this.opts.focus?.() ?? []).filter((symbol) => this.listed?.has(symbol)));
    } catch (error) {
      this.log.warn("screener: Focus unreadable", { error: String(error) });
      return new Set();
    }
  }

  /** The Reversal Setups of this second (PRD §10.7); returns the Hints derived from them. */
  private reversalStep(ts: number, focus: ReadonlySet<string>): Hint[] {
    const { reversal } = this.opts;
    if (!reversal || !this.opts.breakout) return [];
    try {
      const btcChg15mPct = this.minutesChange(BTC, BTC_MIN, ts) ?? this.candlesChange(BTC, BTC_MIN, ts);
      const impulses = new Map(this.impulses.rows().map((r) => [r.symbol, r]));
      const step = reversal.tick({
        ts, focus, candidates: this.candidates(),
        market: (symbol) => this.reversalMarket(symbol, ts, impulses.get(symbol) ?? null, symbol === BTC ? null : btcChg15mPct),
      });
      return step ? this.publishReversal(step) : [];
    } catch (error) {
      this.log.warn("screener: reversal step failed", { error: String(error) });
      return [];
    }
  }

  private publishReversal({ event, hints }: ReversalStep): Hint[] {
    if (event.rows.length > 0 || event.removed.length > 0 || event.endedPlans) this.publish({ type: "reversal", data: event });
    return hints;
  }

  private reversalMarket(symbol: string, ts: number, impulse: ImpulseRow | null, btcChg15mPct: number | null): ReversalMarket | null {
    const state = this.states.get(symbol);
    const candles = this.opts.breakout?.candles5m(symbol);
    const tickSize = this.tickSizes.get(symbol);
    // a price that stopped coming is no longer the price
    if (!state || state.last === null || !candles || tickSize === undefined || ts - this.frameAt > PRICE_GAP_MS) return null;
    return {
      closed5m: candles.closed, forming5m: candles.forming, price: state.last, tickAt: state.tickAt, tickSize, btcChg15mPct,
      impulse: impulse && { side: impulse.side, since: impulse.since },
      levels: this.opts.breakout!.htfLevels(symbol),
      liquidations: this.lastMinute(symbol), cascadeUsdt: this.cascadeUsdt(symbol, state),
    };
  }

  private restoreImpulses(): void {
    if (this.impulses.symbols().length > 0) return; // stopped and started within one process: nothing was forgotten
    try {
      const now = this.opts.now();
      const lines = this.opts.loadImpulses?.(now - this.impulses.memoryMs) ?? [];
      this.impulses.restore(lines.flatMap(({ event, payload }) => {
        const row = impulseRow.safeParse(payload);
        return row.success ? [{ raised: event === "raised", row: row.data }] : [];
      }), now);
      // a page that connects before the first tick gets these rows in its `snapshot`: one that ends in that tick has to
      // reach it as `removed`
      for (const row of this.impulses.rows()) this.emittedImpulses.set(row.symbol, "");
    } catch (error) {
      this.log.warn("screener: journal unreadable, open Impulses not taken back", { error: String(error) });
    }
  }

  private restoreBreakoutRetests(): void {
    try {
      const lines = this.opts.loadBreakouts?.(this.opts.now() - CFG.levelRetest.hours * 3_600_000) ?? [];
      this.levelRetests.restore(lines.flatMap(({ state, payload }) => {
        const line = state === "confirmed" ? confirmedLine.safeParse(payload) : null;
        if (!line?.success) return [];
        const { memo, ...breakout } = line.data;
        return [{ ...breakout, ...memo }];
      }));
    } catch (error) {
      this.log.warn("screener: journal unreadable, confirmed Breakouts not watched for a retest", { error: String(error) });
    }
  }

  /** The retests of this second, for Telegram (PRD §13.2). Only live prices: ones carried over a gap would make a false one. */
  private retestStep(ts: number): void {
    if (!this.pricesLive(ts, 0)) return;
    const priceOf = (symbol: string) => {
      const state = this.states.get(symbol);
      return this.listed?.has(symbol) && state?.tickAt != null && state.tickAt >= this.gapEndedAt ? state.last : null;
    };
    try {
      const retests = this.levelRetests.step(ts, this.gapEndedAt, priceOf);
      if (this.slopingWatch) {
        const coins = (this.slopingWanted() && this.opts.breakout?.members()) || new Set<string>();
        retests.push(...this.slopingWatch.step(ts, coins, this.gapEndedAt, priceOf));
      }
      if (retests.length > 0) this.publish({ type: "retest", data: { ts, retests } });
    } catch (error) {
      this.log.warn("screener: retest step failed", { error: String(error) });
    }
  }

  /** A failure to tell must not throw away the level retests already found in this second. */
  private slopingWanted(): boolean {
    try {
      return this.opts.slopingRetests!();
    } catch (error) {
      this.log.warn("screener: Sloping Line retest switch unreadable", { error: String(error) });
      return false;
    }
  }

  private restoreHints(): void {
    try {
      const longestMs = Math.max(...SERVER_RULES.map((r) => r.cooldownSec)) * 1000;
      this.hintRules.restore(this.opts.lastHints?.(this.opts.now() - longestMs) ?? []);
      for (const ruleId of ["H05", "H33"]) {
        for (const { symbol, ts, payload } of this.opts.hintsSince?.(ruleId, this.opts.now() - HourMoveTracker.memoryMs) ?? []) {
          if (payload.side === "long" || payload.side === "short") this.hourMoves.toldOf(symbol, payload.side, ts);
        }
      }
      for (const { symbol, ts } of this.opts.hintsSince?.("H34", this.opts.now() - BtcFallWatch.memoryMs) ?? []) this.btcFalls?.toldOf(symbol, ts);
      this.pumpLevels?.restore(this.opts.hintsSince?.("H28", this.opts.now() - PumpLevelWatch.memoryMs) ?? []);
    } catch (error) {
      this.log.warn("screener: hints unreadable, their cooldowns start over", { error: String(error) });
    }
  }

  /** H28: the pumps that have come to a 4h level in this second (PRD §10.9). */
  private pumpLevelStep(ts: number): Hint[] {
    if (!this.pumpLevels || !this.pricesLive(ts, 0)) return [];
    try {
      return this.pumpLevels.step(ts, this.pumpRows(ts), (symbol) => {
        const state = this.states.get(symbol);
        const low = state?.window.low() ?? null;
        const tickSize = this.tickSizes.get(symbol);
        return !this.listed?.has(symbol) || !state || state.last === null || low === null || tickSize === undefined ? null : { price: state.last, low, tickSize };
      });
    } catch (error) {
      this.log.warn("screener: pump levels step failed", { error: String(error) });
      return [];
    }
  }

  /** H34: the coins that fell with BTC in the minute that has just closed (PRD §10.2.2); their Hints come with their candles. */
  private btcFallStep(ts: number, sec: number): void {
    // a lagging stream is judged by its own second, as the prices were kept
    this.btcFalls?.step(sec * 1000, this.pricesLive(ts, MIN_MS), () => {
      const start = Math.floor(sec / 60) * 60 - 60;
      const move = (state: SymbolState | undefined, price: number | null): number | null => {
        const from = state?.ring.priceAt(start - 1) ?? null;
        return from === null || from === 0 || price === null ? null : (price / from - 1) * 100;
      };
      const btc = this.states.get(DEFAULTS.rating.benchmark);
      const lows = Array.from({ length: sec - start + 1 }, (_, i) => btc?.ring.priceAt(start + i) ?? Infinity);
      const coins: FallMarket[] = [];
      for (const [symbol, state] of this.states) {
        const movePct = this.listed?.has(symbol) ? move(state, state.last) : null;
        if (movePct !== null) coins.push({ symbol, quoteVolume24h: state.quoteVolume24h, movePct });
      }
      const low = Math.min(...lows);
      return { btcLowPct: move(btc, Number.isFinite(low) ? low : null), coins };
    });
  }

  /** The coins H28 watches: the Impulses up of the table, and the rises of coins that have the row of a fall there. */
  private pumpRows(ts: number): PumpRow[] {
    return this.impulses.rows().flatMap((row) => (row.side === "long" ? row : (this.states.get(row.symbol)?.rise.row(row.symbol, ts) ?? [])));
  }

  /** The rule Hints of this second (PRD §11.3) for every listed symbol. */
  private hintStep(ts: number, sec: number): HintStep {
    const out: HintStep = { raised: [], ended: [] };
    const btc = this.states.get(DEFAULTS.rating.benchmark);
    const btcChg5mPct = this.pricesLive(ts, CFG.change5mSec * 1000) ? (btc?.ring.changePct(sec, CFG.change5mSec) ?? null) : null;
    const betas = this.betas();
    let failure: { symbol: string; error: string } | null = null;
    for (const [symbol, state] of this.states) {
      if (state.last === null || !this.listed?.has(symbol)) continue;
      try {
        const { raised, ended } = this.hintRules.step({ symbol }, this.hintContext(symbol, state, ts, btcChg5mPct, betas[symbol] ?? null), ts);
        out.raised.push(...raised);
        out.ended.push(...ended);
      } catch (error) {
        failure ??= { symbol, error: String(error) };
      }
    }
    // once per outage, not every second
    if (failure && !this.hintsFailing) this.log.warn("screener: rule hints failed", failure);
    this.hintsFailing = failure !== null;
    return out;
  }

  /**
   * Whether the prices of the last `windowMs` came from a running stream. Without it they are carried forward: against
   * the live OI they would give H09, and the first price after the gap would look like a move of five minutes.
   */
  private pricesLive(ts: number, windowMs: number): boolean {
    return ts - this.frameAt <= PRICE_GAP_MS && ts - this.gapEndedAt >= windowMs;
  }

  private hintContext(symbol: string, state: SymbolState, ts: number, btcChg5mPct: number | null, beta: number | null): ServerHintContext {
    const lastMinute = this.lastMinute(symbol);
    return {
      oiChg15mPct: this.oiChange(symbol, null, DEFAULTS.candidates.oiFallback.hintMaxAgeMin),
      priceChg15mPct: this.minutesChange(symbol, OI_MIN, ts),
      liquidations: lastMinute,
      // the turnover is only looked up when something was liquidated: for most symbols that is hardly ever
      cascadeUsdt: lastMinute.long + lastMinute.short > 0 ? this.cascadeUsdt(symbol, state) : null,
      funding8hPct: this.opts.funding8hPct?.(symbol) ?? null,
      longShortRatio: this.opts.longShortRatio?.(symbol) ?? null,
      btcChg5mPct,
      beta,
    };
  }

  /** Price change over whole minutes in percent, against the first price of the minute back then; null without live prices since. */
  private minutesChange(symbol: string, minutes: number, ts: number): number | null {
    const state = this.states.get(symbol);
    if (!state || state.last === null || !this.pricesLive(ts, minutes * MIN_MS)) return null;
    const before = state.minutes.priceAt(Math.floor(ts / MIN_MS) - minutes);
    return before === null || before === 0 ? null : (state.last / before - 1) * 100;
  }

  /** The same from the 5m candles, against the open of the candle back then: for the first minutes after a start. */
  private candlesChange(symbol: string, minutes: number, ts: number): number | null {
    const last = this.states.get(symbol)?.last ?? null;
    const back = ts - minutes * MIN_MS;
    const before = this.opts.breakout?.candles5m(symbol)?.closed.findLast((k) => k.t <= back);
    if (last === null || ts - this.frameAt > PRICE_GAP_MS || !before || back - before.t >= 5 * MIN_MS) return null;
    return (last / before.o - 1) * 100;
  }

  private lastMinute(symbol: string): Readonly<Record<Side, number>> {
    return this.opts.liquidations?.lastMinute(symbol) ?? { long: 0, short: 0 };
  }

  /** `liq.cascade` of a symbol now, USDT; null while its turnover is unknown. */
  private cascadeUsdt(symbol: string, state: SymbolState): number | null {
    const candles = this.opts.breakout?.closed5m(symbol) ?? null;
    const hour = candles && hourTurnoverPerMin(candles, 5 * MIN_MS, DEFAULTS.liq.cascade.turnoverAvgMin);
    // no hour of candles (outside the Universe, warming up, a gap): the average minute of the last 24 h stands in
    return cascadeThreshold(hour ?? (state.quoteVolume24h > 0 ? state.quoteVolume24h / DAY_MIN : null));
  }

  /** The Scalp Rating every `rating.recalcSec` (PRD §10.6), published as `rating`. */
  private ratingStep(ts: number): void {
    const ctx = this.ratingContext(ts);
    const event = ctx && this.opts.rating!.tick(ctx);
    if (event) this.publish({ type: "rating", data: event });
  }

  /** «Монеты в игре» every `inPlay.recalcSec` (PRD §10.8), published as `inPlay`. */
  private inPlayStep(ts: number): void {
    if (!this.listed || !this.tickers24hLoaded) return; // a top of the few symbols seen so far would not be the top
    if (this.inPlay && ts - this.inPlay.ts < DEFAULTS.inPlay.recalcSec * 1000) return;
    const markets = this.listedInfo.flatMap(({ symbol, onboardDate }) => {
      const state = this.states.get(symbol);
      return state && !this.isSilent(state) ? [{ symbol, listedAt: onboardDate, high24h: state.high24h, low24h: state.low24h, quoteVolume24h: state.quoteVolume24h }] : [];
    });
    const funding = (symbol: string) => {
      try {
        return this.opts.funding8hPct?.(symbol) ?? null;
      } catch {
        return null; // H14 asks the same source every second and logs its failure
      }
    };
    this.inPlay = { ts, rows: inPlayRows(markets, ts, funding) };
    this.publish({ type: "inPlay", data: this.inPlay });
  }

  /** «Просыпаются» (PRD §10.11): a sample of the 24h turnovers every minute, the list every `waking.recalcSec`, published as `waking`. */
  private wakingStep(ts: number): void {
    const coins = this.wakingCoins;
    if (!coins || !this.listed || !this.tickers24hLoaded || !this.pricesLive(ts, 0)) return; // a turnover carried over a gap is an old one
    if (ts - this.wakingSampledAt >= DEFAULTS.waking.gapMin * MIN_MS) {
      // the quiet coins first: the cold start asks for the same candles of the others
      const turnover = (symbol: string) => this.states.get(symbol)?.quoteVolume24h ?? 0;
      coins.reload([...this.listed].sort((a, b) => turnover(a) - turnover(b)));
    }
    this.wakingSampledAt = ts;
    const recalc = !this.waking || ts - this.waking.ts >= DEFAULTS.waking.recalcSec * 1000;
    const markets: WakingMarket[] = [];
    for (const symbol of this.listed) {
      const state = this.states.get(symbol);
      if (!state || DEFAULTS.inPlay.exclude.includes(symbol)) continue;
      const live = this.isLive(state);
      if (live) coins.sample(symbol, ts, state);
      // a halted coin leaves the list as it leaves «Монеты в игре»: its last extremes and price stay in the stream's numbers
      if (recalc && !this.isSilent(state)) {
        const { last, high24h, low24h, quoteVolume24h, asOf } = state;
        markets.push({ symbol, last, high24h, low24h, change24hPct: round(state.change24hPct, 3), quoteVolume24h, asOf, live });
      }
    }
    if (!recalc) return;
    try {
      const { event, woke } = coins.step(markets, ts, { oiChange: (symbol) => this.oiChange(symbol), pumps: (symbol) => (this.opts.pumpHabit ? this.opts.pumpHabit(symbol) : null) });
      this.waking = event;
      this.publish({ type: "waking", data: event });
      if (woke.length > 0) this.publish({ type: "wokeUp", data: { ts, rows: woke } });
    } catch (error) {
      this.wakingFailed(error);
    }
  }

  /**
   * Each error once per outage, whichever coins it hits: what failed is tried again every minute, so an outage is over when the
   * same has not come for some. Another error is another outage, or one unreadable coin would hide a broken database.
   */
  private wakingFailed(error: unknown, symbol = ""): void {
    const now = this.opts.now();
    for (const [known, at] of this.wakingErrors) if (now - at > OUTAGE_OVER_MS) this.wakingErrors.delete(known);
    const key = symbol ? String(error).replaceAll(symbol, "") : String(error);
    if (!this.wakingErrors.has(key)) this.log.warn("screener: waking coins incomplete", { error: String(error) });
    this.wakingErrors.set(key, now);
  }

  /** It has traded since the stream began or came back: until then its numbers may lack what was traded meanwhile. */
  private isLive(state: SymbolState): boolean {
    return state.tickAt !== null && state.tickAt >= this.gapEndedAt;
  }

  /**
   * Whether a symbol has not traded for `inPlay.silentMin` while the stream ran: `!miniTicker@arr` leaves out what did not
   * change, so a halted coin keeps its last extremes until the next list. A symbol never seen in the stream counts from
   * the 24h numbers, and after a gap in the stream every symbol gets the time anew.
   */
  private isSilent(state: SymbolState): boolean {
    const since = Math.max(state.tickAt ?? this.tickers24hAt, this.gapEndedAt);
    return this.frameAt - since > DEFAULTS.inPlay.silentMin * MIN_MS;
  }

  /** What the rating reads from the screener at this second; null without a rating, a Breakout or the list. */
  private ratingContext(ts: number): RatingContext | null {
    const { rating, breakout } = this.opts;
    if (!rating || !breakout || !this.listed) return null;
    return {
      ts,
      universe: breakout.members(),
      candles5m: (symbol) => breakout.closed5m(symbol),
      turnover: (symbol) => this.states.get(symbol)?.quoteVolume24h ?? 0,
      lastTickAt: (symbol) => this.states.get(symbol)?.tickAt ?? null,
      impulses: this.impulses.rows(),
      breakouts: this.breakoutRows(),
    };
  }

  /**
   * Each Signal with the SR of its symbol at this second, scored for that Signal's own side and setup (PRD §13.1: the
   * notification filter), even when another Signal of the symbol would win the rating's direction; a symbol the rating
   * does not rate keeps none.
   */
  private withSr(ts: number, signals: SignalEvent[]): SignalEvent[] {
    if (signals.length === 0) return signals;
    const ctx = this.ratingContext(ts);
    if (!ctx) return signals;
    return signals.map((e) => {
      const sr = this.opts.rating!.instantSr(e.signal.symbol, ctx, ratingSignalOf(e.signal));
      return sr === null ? e : { ...e, signal: { ...e.signal, sr } };
    });
  }

  /** The Impulse of one symbol at this second (PRD §10.2): only symbols at or above the turnover floor are scanned. */
  private impulseStep(symbol: string, state: SymbolState, sec: number, ts: number, mode: ImpulseMode): ImpulseEvent[] {
    const scanned = state.quoteVolume24h >= DEFAULTS.impulse.minQuoteVol24h;
    const metrics = scanned && state.last !== null ? state.window.metrics(state.last) : null;
    state.rise.step(metrics?.upPct ?? null, ts);
    const condition = metrics && this.impulses.condition(symbol, metrics, mode);
    const r5 = state.ring.changePct(sec, IMPULSE.windowSec);
    return this.impulses.step(symbol, condition, r5, ts);
  }

  /**
   * The moves of 10% within an hour at this second (PRD §10.2.1); returns the Hints of the new ones. A coin whose Impulse of
   * the same side was told of within a day gets a row and no Hint.
   */
  private hourMoveStep(ts: number, impulseEvents: readonly ImpulseEvent[]): Hint[] {
    const { pct, minQuoteVol24h } = CFG.hourMove;
    for (const event of impulseEvents) if (event.type === "raised") this.hourMoves.toldOf(event.row.symbol, event.row.side, ts);
    const hints: Hint[] = [];
    const seen = new Set<string>();
    for (const [symbol, state] of this.states) {
      if (state.last === null || state.quoteVolume24h < minQuoteVol24h || !this.listed?.has(symbol)) continue;
      seen.add(symbol);
      const metrics = state.hour.metrics(state.last);
      const row = this.hourMoves.step(symbol, metrics && impulseCondition(metrics, "move", pct), ts);
      if (row) hints.push(hourMoveHint(row, ts));
    }
    // delisted, or its turnover fell below the floor: the row runs out like any other
    for (const symbol of this.hourMoves.symbols()) if (!seen.has(symbol)) this.hourMoves.step(symbol, null, ts);
    return hints;
  }

  private hourMoveRows(): HourMoveRow[] {
    return this.hourMoves.rows().map((row) => ({ ...row, oiChg15mPct: this.oiChange(row.symbol) }));
  }

  private impulseMode(): ImpulseMode {
    try {
      return this.opts.impulseMode?.() ?? IMPULSE.mode;
    } catch (error) {
      this.log.warn("screener: impulse mode unreadable, using the default", { error: String(error) });
      return IMPULSE.mode;
    }
  }

  /** The Breakout of this second: the Universe follows the list and the live turnovers (PRD §10.1). */
  private breakoutStep(ts: number, focus: ReadonlySet<string>): BreakoutEvent[] {
    const breakout = this.opts.breakout;
    if (!breakout || !this.listed || !this.tickers24hLoaded) return [];
    try {
      const turnover = (symbol: string) => this.states.get(symbol)?.quoteVolume24h ?? 0;
      if (this.opts.reversal) breakout.follow(focus);
      breakout.refreshUniverse(this.listedInfo, turnover, ts, this.universeDirty);
      this.universeDirty = false;
      return breakout.tick(ts, (symbol) => this.states.get(symbol)?.last ?? null);
    } catch (error) {
      this.log.warn("screener: breakout step failed", { error: String(error) });
      return [];
    }
  }

  private breakoutRows(): BreakoutRow[] {
    return this.opts.breakout?.rows() ?? [];
  }

  private warmupStatus(): WarmupStatus {
    return this.opts.breakout?.warmup() ?? { ready: 0, total: 0 };
  }

  /** Journal, `diff` (rows that changed and rows that left), one `signal` per new Signal or Breakout step, and returns the Hints derived from them. */
  private publishSignals(ts: number, events: ImpulseEvent[], breakoutEvents: BreakoutEvent[]): Hint[] {
    const journal: JournalEntry[] = [];
    const signals: SignalEvent[] = [];
    for (const event of events) {
      const { row } = event;
      journal.push({
        signalId: row.id, ts, symbol: row.symbol, kind: "impulse5m", side: row.side,
        event: event.type === "raised" ? "raised" : "state", state: row.state,
        payload: { ...row, oiChg15mPct: this.oiChange(row.symbol) },
      });
      if (event.type === "raised") signals.push({ ts, signal: event.signal });
    }
    for (const event of breakoutEvents) {
      const { row } = event;
      journal.push({
        signalId: row.id, ts, symbol: row.symbol, kind: "breakout15m", side: row.side,
        event: event.type === "raised" ? "raised" : "state", state: row.state,
        // the memo lets a restart take the Signal back instead of raising it again
        payload: event.type === "expired" ? row : { ...row, memo: event.memo },
      });
      if (event.type === "state" && row.state === "confirmed" && event.memo.confirmedAt !== null) {
        this.levelRetests.add({ id: row.id, symbol: row.symbol, side: row.side, level: row.level, atr: event.memo.atr, confirmedAt: event.memo.confirmedAt });
      }
      // what a trader acts on reaches the browser as `signal` (pulse, later the notifications of PRD §10.4): a break
      // and its confirmation. «Готовится» and «Ложный пробой» are journaled and shown, but do not pulse
      if (event.type !== "expired" && (row.state === "breaking" || row.state === "confirmed")) signals.push({ ts, signal: event.signal });
    }
    // SR of each published Signal goes into its journal line too: the journal is what signal quality is checked on
    const published = this.withSr(ts, signals);
    const srById = new Map(published.flatMap((e) => (e.signal.sr === undefined ? [] : [[e.signal.id, e.signal.sr] as const])));
    for (const entry of journal) {
      const sr = srById.get(entry.signalId);
      if (sr !== undefined) entry.payload = { ...(entry.payload as object), sr };
    }
    if (journal.length > 0 && this.opts.journal) {
      try {
        this.opts.journal(journal);
      } catch (error) {
        this.log.warn("screener: signals journal write failed", { error: String(error) });
      }
    }

    const upserts: ImpulseRow[] = [];
    const current = new Map(this.impulseRows(ts).map((r) => [r.symbol, r]));
    for (const [symbol, row] of current) {
      const json = JSON.stringify(row);
      if (this.emittedImpulses.get(symbol) === json) continue;
      this.emittedImpulses.set(symbol, json);
      upserts.push(row);
    }
    const removed: string[] = [];
    for (const symbol of this.emittedImpulses.keys()) {
      if (current.has(symbol)) continue;
      this.emittedImpulses.delete(symbol);
      removed.push(symbol);
    }
    const hourMoves: HourMoveRow[] = [];
    const currentHourMoves = new Map(this.hourMoveRows().map((r) => [r.symbol, r]));
    for (const [symbol, row] of currentHourMoves) {
      const json = JSON.stringify(row);
      if (this.emittedHourMoves.get(symbol) === json) continue;
      this.emittedHourMoves.set(symbol, json);
      hourMoves.push(row);
    }
    const removedHourMoves = [...this.emittedHourMoves.keys()].filter((symbol) => !currentHourMoves.has(symbol));
    for (const symbol of removedHourMoves) this.emittedHourMoves.delete(symbol);
    const breakouts: BreakoutRow[] = [];
    const currentBreakouts = new Map(this.breakoutRows().map((r) => [`${r.symbol}:${r.side}`, r]));
    for (const [key, row] of currentBreakouts) {
      const json = JSON.stringify(row);
      if (this.emittedBreakouts.get(key) === json) continue;
      this.emittedBreakouts.set(key, json);
      breakouts.push(row);
    }
    const removedBreakouts: string[] = [];
    for (const key of this.emittedBreakouts.keys()) {
      if (currentBreakouts.has(key)) continue;
      this.emittedBreakouts.delete(key);
      removedBreakouts.push(key);
    }
    const warmup = this.warmupStatus();
    const warmupJson = JSON.stringify(warmup);
    const warmupChanged = warmupJson !== this.emittedWarmup;
    this.emittedWarmup = warmupJson;
    if (upserts.length > 0 || removed.length > 0 || hourMoves.length > 0 || removedHourMoves.length > 0 || breakouts.length > 0 || removedBreakouts.length > 0 || warmupChanged) {
      this.publish({
        type: "diff",
        data: { ts, impulses: upserts, removed, hourMoves, removedHourMoves, breakouts, removedBreakouts, ...(warmupChanged && { warmup }) },
      });
    }
    for (const signal of published) this.publish({ type: "signal", data: signal });
    return [...events.map((e) => impulseHint(e, ts)), ...breakoutEvents.map((e) => breakoutHint(e, ts))].filter((h) => h !== null);
  }

  /** Stores the Hints of this second and sends them in one `hint`; the page picks the ones of the symbols on its charts. */
  private publishHints(ts: number, hints: readonly Hint[], ended: readonly Hint[]): void {
    const over = ended.filter((h) => h.severity === "critical").map((h) => h.id); // the other cards time out by themselves
    if (hints.length === 0 && over.length === 0) return;
    try {
      if (hints.length > 0) this.opts.hintJournal?.(hints);
    } catch (error) {
      this.log.warn("screener: hints write failed", { error: String(error) });
    }
    this.publish({ type: "hint", data: { ts, hints: [...hints], ended: over } });
  }

  /** The tracker's rows with the OI and RVOL columns filled in. */
  private impulseRows(ts: number): ImpulseRow[] {
    return this.impulses.rows().map((row) => ({
      ...row, oiChg15mPct: this.oiChange(row.symbol), rvol5m: this.opts.breakout?.rvol5m(row.symbol, ts) ?? null,
    }));
  }

  /** `decimals`: null = as it is, for a threshold. */
  private oiChange(symbol: string, decimals: number | null = 2, maxAgeMin?: number): number | null {
    try {
      const value = this.opts.oiChange15m?.(symbol, maxAgeMin) ?? null;
      return value === null || !Number.isFinite(value) ? null : decimals === null ? value : round(value, decimals);
    } catch (error) {
      this.log.warn("screener: OI change unreadable", { symbol, error: String(error) });
      return null;
    }
  }

  private publish(event: EngineEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.log.warn("screener: listener failed", { error: String(error) });
      }
    }
  }

  private async refreshListed(): Promise<void> {
    let delayMs = CFG.loadRetrySec * 1000;
    try {
      const symbols = await this.opts.loadListed();
      this.listed = new Set(symbols.map((s) => s.symbol));
      this.listedInfo = symbols;
      this.tickSizes = new Map(symbols.map((s) => [s.symbol, s.tickSize]));
      this.universeDirty = true;
      for (const state of this.states.values()) state.emitted = null; // a changed list re-sends everything
      delayMs = DEFAULTS.rest.exchangeInfoCacheMin * 60_000;
      this.log.info("screener: list loaded", { symbols: this.listed.size });
      void this.coldStart();
    } catch (error) {
      this.log.warn("screener: exchangeInfo load failed, retrying", { error: String(error) });
    }
    if (this.started) this.listedTimer = setTimeout(() => void this.refreshListed(), delayMs);
  }

  private async seedTickers(): Promise<void> {
    try {
      for (const t of await this.opts.loadTickers()) {
        const state = this.state(t.symbol);
        if (state.last !== null) continue; // the live stream is newer
        state.last = t.last;
        state.change24hPct = t.change24hPct;
        state.high24h = t.high24h;
        state.low24h = t.low24h;
        state.quoteVolume24h = t.quoteVolume24h;
      }
      this.tickers24hLoaded = true;
      this.tickers24hAt = this.opts.now();
      this.universeDirty = true;
      void this.coldStart();
    } catch (error) {
      this.log.warn("screener: 24h tickers load failed, retrying", { error: String(error) });
      if (this.started) this.tickersTimer = setTimeout(() => void this.seedTickers(), CFG.loadRetrySec * 1000);
    }
  }

  /**
   * Cold start of the Impulse and of the hour moves (PRD §10.2): once the list and the 24h turnovers are known, the 1m
   * klines of the last hour of every scanned symbol fill its price windows, so the screener works at once instead of
   * after five minutes, or an hour. Each candle becomes open → first extreme → second extreme → close spread over its
   * minute (the order of high and low is a guess from the candle's colour); live prices always win.
   */
  private async coldStart(): Promise<void> {
    const load = this.opts.loadColdStart;
    if (!load || this.coldStarted || !this.listed || !this.tickers24hLoaded) return;
    this.coldStarted = true;
    const symbols = [...this.states]
      .filter(([symbol, s]) => this.listed!.has(symbol) && s.quoteVolume24h >= Math.min(DEFAULTS.impulse.minQuoteVol24h, CFG.hourMove.minQuoteVol24h))
      .sort((a, b) => b[1].quoteVolume24h - a[1].quoteVolume24h)
      .map(([symbol]) => symbol);
    let filled = 0;
    let failed = 0;
    let next = 0;
    const worker = async () => {
      while (this.started && next < symbols.length) {
        const symbol = symbols[next++];
        try {
          this.backfill(symbol, await load(symbol));
          filled++;
        } catch {
          failed++;
        }
      }
    };
    await Promise.all(Array.from({ length: COLD_START_CONCURRENCY }, worker));
    this.log.info("screener: impulse cold start done", { symbols: symbols.length, filled, failed });
    // Nothing came back (REST down at boot): try again with the next exchangeInfo refresh
    if (filled === 0 && failed > 0) this.coldStarted = false;
  }

  private backfill(symbol: string, candles: Candle[]): void {
    const state = this.states.get(symbol);
    if (!state || candles.length === 0) return;
    const nowSec = this.priceSec(this.opts.now());
    const older = new Map<number, number>(); // the prices before those the ring reaches back to
    for (const c of candles) {
      const start = Math.floor(c.t / 1000);
      const span = Math.min(MINUTE_SPAN, nowSec - 1 - start); // the forming candle only reaches up to now
      // a candle from the future (clock skew) would plant wrong prices; one older than the ring is for the hour only
      if (span < 0) continue;
      const inRing = start + MINUTE_SPAN >= nowSec - CFG.priceBufferSec;
      for (const { sec, price } of minutePath(c, span)) {
        older.set(start + sec, price);
        if (inRing) state.ring.backfill(start + sec, price);
      }
    }
    state.window.rebuild(nowSec, (sec) => state.ring.priceAt(sec));
    state.hour.rebuild(nowSec, (sec) => state.ring.priceAt(sec) ?? older.get(sec) ?? null);
    this.impulses.release(symbol);
    // «Просыпаются» needs the same candles; it asks for those of the other coins itself
    if (this.isLive(state)) this.wakingCoins?.backfill(symbol, candles, this.opts.now(), state);
  }
}

/** The rating's view of a published Signal (only a break or a confirmation of a Breakout is published). */
function ratingSignalOf(signal: Signal): RatingSignal | null {
  if (signal.kind === "impulse5m") return { kind: "impulse5m", side: signal.side };
  const state = signal.state;
  if (state !== "preparing" && state !== "breaking" && state !== "confirmed") return null;
  return { kind: "breakout15m", side: signal.side, state, strength: signal.strength ?? 0 };
}
