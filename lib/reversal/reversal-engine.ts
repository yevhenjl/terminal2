import { DEFAULTS } from "@/config/defaults";
import { reversalHint } from "@/lib/hints/derived";
import { consoleLogger, type Logger } from "@/lib/log";
import type { Hint, PlanHistory, Side } from "@/lib/types";
import type { EndedPlan, ReversalEvent, ReversalRow } from "./events";
import type { ReversalWeights } from "./exhaustion";
import { isConfirmed } from "./history";
import type { ReversalEntry } from "./journal";
import { OneMinuteFeed, pickStreams, type OneMinuteFeedOptions } from "./one-minute-feed";
import { reversalLine, ReversalTracker, type ReversalChange, type ReversalInput } from "./tracker";

const CFG = DEFAULTS.reversal;

export interface ReversalEngineOptions extends Pick<OneMinuteFeedOptions, "ws" | "loadKlines"> {
  /** OI change in percent over so many minutes (Bybit, OI fallback); null = unknown. */
  oiChangePct: (symbol: string, minutes: number) => number | null;
  /** Median spread now, bps; null = unknown. */
  spreadBps: (symbol: string, now: number) => number | null;
  funding8hPct: (symbol: string) => number | null;
  /** «Риск на сделку» from the settings. */
  riskUsdt: () => number;
  takerFeeBps: () => number;
  /** Weights of E. */
  weights: () => ReversalWeights;
  /** What the backtest says of the plans of either side with the settings of now; null without such a run. */
  planHistory: (side: Side) => PlanHistory | null;
  /** Exchange time, ms. */
  now: () => number;
  /** Appends to the `reversals` table. */
  journal?: (entries: ReversalEntry[]) => void;
  /** The last line of every Setup since a time, read once at start. */
  loadLatest?: (sinceTs: number) => Pick<ReversalEntry, "state" | "payload">[];
  log?: Logger;
}

/** What the screener hands over about one symbol; the engine adds the 1m candles, OI, funding, spread and risk. */
export type ReversalMarket = Pick<
  ReversalInput, "closed5m" | "forming5m" | "price" | "impulse" | "levels" | "liquidations" | "cascadeUsdt" | "btcChg15mPct" | "tickSize"
>;

export interface ReversalContext {
  ts: number;
  /** Listed symbols on the trader's charts. */
  focus: ReadonlySet<string>;
  candidates: readonly string[];
  /** Null while the symbol has no 5m candles or no price. */
  market: (symbol: string) => ReversalMarket | null;
}

export interface ReversalStep {
  event: ReversalEvent;
  hints: Hint[];
}

/**
 * The Reversal Setups of the server (PRD §10.7, ADR-0002): once a second the state machine for Focus and the Candidates,
 * the 1m and trade streams for those that wait for a Trigger or have a plan, the journal, and what `/api/stream` sends.
 */
export class ReversalEngine {
  private readonly tracker = new ReversalTracker();
  private readonly feed: OneMinuteFeed;
  /** Rows as last sent, by symbol. */
  private readonly sent = new Map<string, string>();
  /** The ended plans as last sent. */
  private sentEnded = "";
  /** When each symbol last needed the streams. */
  private readonly neededAt = new Map<string, number>();
  /** The last trade of each symbol with the streams. */
  private readonly trades = new Map<string, { price: number; at: number }>();
  private listener: ((step: ReversalStep) => void) | null = null;
  private readonly failing = new Set<string>();
  private started = false;
  private readonly log: Logger;

  constructor(private readonly opts: ReversalEngineOptions) {
    this.log = opts.log ?? consoleLogger;
    this.feed = new OneMinuteFeed({ ws: opts.ws, loadKlines: opts.loadKlines, log: this.log, onPrice: (symbol, price) => this.onTrade(symbol, price) });
  }

  /** What a trade changed between two seconds: a plan cancelled by a new extreme does not wait. */
  listen(listener: (step: ReversalStep) => void): void {
    this.listener = listener;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    if (this.tracker.symbols().length > 0) return; // stopped and started within one process
    try {
      const now = this.opts.now();
      const lines = this.opts.loadLatest?.(now - CFG.restoreLookbackMin * 60_000) ?? [];
      this.tracker.restore(lines.flatMap(({ payload }) => {
        const line = reversalLine.safeParse(payload);
        if (!line.success) return [];
        const { memo, outcome, ...row } = line.data;
        return [{ row, memo, ...(outcome !== undefined && { outcome }) }];
      }), now);
    } catch (error) {
      this.tracker.restore([], this.opts.now());
      this.log.warn("reversal: journal unreadable, open Setups not taken back", { error: String(error) });
    }
  }

  stop(): void {
    this.started = false;
    this.feed.stop();
  }

  rows(): ReversalRow[] {
    return this.tracker.rows().map((row) => this.withHistory(row));
  }

  private withHistory(row: ReversalRow): ReversalRow {
    const history = this.opts.planHistory(row.side);
    return { ...row, history, calibrated: isConfirmed(history) };
  }

  /** Plans that ended in the last minutes, with the reason. */
  endedPlans(): EndedPlan[] {
    return this.tracker.endedPlans();
  }

  /** The plan's side while the Setup is in «Триггер», for the Scalp Rating (PRD §10.6 step 2). */
  side(symbol: string): Side | null {
    const row = this.tracker.row(symbol);
    return row?.state === "trigger" ? row.side : null;
  }

  /** One second. */
  tick({ ts, focus, candidates, market }: ReversalContext): ReversalStep | null {
    const followed = new Set([...focus, ...candidates]);
    const changes: ReversalChange[] = [];
    this.feed.refresh(ts);
    for (const symbol of new Set([...followed, ...this.tracker.symbols()])) {
      try {
        changes.push(...this.tracker.step(symbol, this.input(symbol, ts, market), followed.has(symbol), ts));
        this.failing.delete(symbol);
      } catch (error) {
        // once per outage of a symbol, not every second
        if (!this.failing.has(symbol)) this.log.warn("reversal: step failed", { symbol, error: String(error) });
        this.failing.add(symbol);
      }
    }
    this.followStreams(ts, focus);
    return this.publish(changes, ts);
  }

  private followStreams(ts: number, focus: ReadonlySet<string>): void {
    const has = new Set(this.feed.symbols());
    const wanted = this.tracker.rows().filter((r) => r.state === "exhaustion" || r.state === "trigger");
    for (const { symbol } of wanted) this.neededAt.set(symbol, ts);
    const picked = pickStreams(wanted.map(({ symbol, e }) => ({ symbol, focus: focus.has(symbol), e })), has, CFG.maxOnDemandStreams);
    // a Setup that goes back and forth between two states would load its history every time
    for (const [symbol, at] of this.neededAt) {
      if (ts - at > CFG.onDemand.keepSec * 1000) this.neededAt.delete(symbol);
      else if (has.has(symbol) && picked.size < CFG.maxOnDemandStreams) picked.add(symbol);
    }
    this.feed.follow(picked);
    for (const symbol of this.trades.keys()) if (!picked.has(symbol)) this.trades.delete(symbol);
  }

  /** A price of the `!miniTicker@arr` frame: up to a second old, so it says nothing of a symbol whose trades come. */
  onPrice(symbol: string, price: number): void {
    if (this.lastTrade(symbol, this.opts.now()) === null) this.judge(symbol, price);
  }

  private onTrade(symbol: string, price: number): void {
    this.trades.set(symbol, { price, at: this.opts.now() });
    this.judge(symbol, price);
  }

  /** The price of the newest trade, or null when none came of late. */
  private lastTrade(symbol: string, nowMs: number): number | null {
    const trade = this.trades.get(symbol);
    return trade && nowMs - trade.at <= CFG.onDemand.tradeFreshSec * 1000 ? trade.price : null;
  }

  /** A price between two seconds. */
  private judge(symbol: string, price: number): void {
    if (this.side(symbol) === null) return;
    const ts = this.opts.now();
    const changes = this.tracker.onPrice(symbol, price, ts);
    if (changes.length === 0) return; // hundreds of trades a second
    const step = this.publish(changes, ts);
    if (step) this.listener?.(step);
  }

  private input(symbol: string, ts: number, market: ReversalContext["market"]): ReversalInput | null {
    const m = market(symbol);
    if (!m) return null;
    return {
      ...m,
      price: this.lastTrade(symbol, ts) ?? m.price,
      oneMinute: this.feed.state(symbol),
      candles1m: this.feed.candles(symbol),
      funding8hPct: this.opts.funding8hPct(symbol),
      oiChangeSince: (t) => this.opts.oiChangePct(symbol, Math.max(1, Math.round((ts - t) / 60_000))),
      spreadBps: this.opts.spreadBps(symbol, ts),
      riskUsdt: this.opts.riskUsdt(), takerFeeBps: this.opts.takerFeeBps(), weights: this.opts.weights(),
    };
  }

  /** Journal lines, Hints, and the rows that changed since they were last sent; null when nothing did. */
  private publish(found: readonly ReversalChange[], ts: number): ReversalStep | null {
    const changes = found.map((change) => ({ ...change, row: this.withHistory(change.row) }));
    const entries = changes.map((change): ReversalEntry => {
      const { row, memo } = change;
      const ended = change.type === "ended";
      return {
        reversalId: row.id, ts, symbol: row.symbol, side: row.side, state: ended ? "ended" : row.state, e: row.e,
        payload: { ...row, memo, ...(ended && { outcome: change.outcome }) },
      };
    });
    if (entries.length > 0) {
      try {
        this.opts.journal?.(entries);
      } catch (error) {
        this.log.warn("reversal: journal write failed", { error: String(error) });
      }
    }
    const rows: ReversalRow[] = [];
    const now = new Map(this.rows().map((r) => [r.symbol, r]));
    for (const [symbol, row] of now) {
      const json = JSON.stringify(row);
      if (this.sent.get(symbol) === json) continue;
      this.sent.set(symbol, json);
      rows.push(row);
    }
    const removed = [...this.sent.keys()].filter((symbol) => !now.has(symbol));
    for (const symbol of removed) this.sent.delete(symbol);
    const endedPlans = this.tracker.endedPlans();
    const ended = endedPlans.map((p) => p.id).join();
    const endedChanged = ended !== this.sentEnded;
    this.sentEnded = ended;
    const hints = changes.map((c) => reversalHint(c, ts)).filter((h) => h !== null);
    if (rows.length === 0 && removed.length === 0 && !endedChanged && hints.length === 0) return null;
    return { event: { ts, rows, removed, ...(endedChanged && { endedPlans }) }, hints };
  }
}
