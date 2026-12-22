import { DEFAULTS } from "@/config/defaults";
import { tfMs } from "@/lib/chart/countdown";
import { consoleLogger, type Logger } from "@/lib/log";
import { FuturesDataQuota } from "./futures-data-quota";

const CFG = DEFAULTS.candidates.longShort;

export interface LongShortRatiosOptions {
  /** Focus and Candidates as of now, Focus first (PRD §10.1). */
  wanted: () => string[];
  /** The newest `globalLongShortAccountRatio` point of a symbol; null when Binance has none. */
  load: (symbol: string) => Promise<{ ratio: number; ts: number } | null>;
  /** `/futures/data/*` requests of the whole process in the current 5-minute window. */
  futuresDataUsed: () => number;
  /** Exchange time, ms. */
  now: () => number;
  /** False with FIXTURES=1: the recording has no long/short ratio. */
  enabled?: boolean;
  log?: Logger;
}

export interface LongShortState {
  /** Symbols with an answer. */
  symbols: number;
  /** Its own `/futures/data` requests in the last 5 minutes, and the most it allows itself. */
  requests5m: number;
  cap5m: number;
}

interface Entry {
  value: { ratio: number; ts: number } | null;
  /** The last 5m period (its start) a request was answered in. */
  doneFor: number;
  /** Local time of the last request. */
  triedAt: number;
}

/**
 * Long/short ratio of accounts (PRD §2) for hint H14: Focus and Candidates only, once per 5m period each, through a
 * queue with its own share of Binance's `/futures/data` cap.
 */
export class LongShortRatios {
  private readonly entries = new Map<string, Entry>();
  private readonly inFlight = new Set<string>();
  private readonly quota: FuturesDataQuota;
  private readonly log: Logger;
  private readonly periodMs = tfMs(CFG.period);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: LongShortRatiosOptions) {
    this.log = opts.log ?? consoleLogger;
    this.quota = new FuturesDataQuota(CFG, opts.futuresDataUsed);
  }

  /** Idempotent. */
  start(): void {
    if (this.opts.enabled === false) return;
    this.timer ??= setInterval(() => this.tick(), 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Accounts long / accounts short; null when the symbol is not followed, has no answer yet, or its point is stale. */
  ratio(symbol: string): number | null {
    const value = this.entries.get(symbol)?.value;
    return value && this.opts.now() - value.ts <= CFG.staleMin * 60_000 ? value.ratio : null;
  }

  state(): LongShortState {
    let symbols = 0;
    for (const { value } of this.entries.values()) if (value) symbols++;
    return { symbols, requests5m: this.quota.used(), cap5m: this.quota.cap5m };
  }

  /** Once a second: ask for the symbols that have no answer of the current period yet. */
  tick(): void {
    try {
      this.step();
    } catch (error) {
      this.log.warn("long/short ratio: tick failed", { error: String(error) });
    }
  }

  private step(): void {
    const wanted = this.opts.wanted();
    const keep = new Set(wanted);
    const local = Date.now();
    // kept for a period after the symbol left: one that goes in and out of the rating's top must not cost a request each time
    for (const [symbol, { triedAt }] of this.entries) if (!keep.has(symbol) && local - triedAt >= this.periodMs) this.entries.delete(symbol);
    // a period starts a little late here: its point is published a few seconds after the boundary
    const period = Math.floor((this.opts.now() - CFG.publishDelaySec * 1000) / this.periodMs) * this.periodMs;
    const due = wanted.filter((symbol) => {
      const entry = this.entries.get(symbol);
      return !this.inFlight.has(symbol) && (!entry || (entry.doneFor < period && local - entry.triedAt >= CFG.retrySec * 1000));
    });
    // the longest without an answer first (Focus first among equals): with more symbols than requests all get their turn
    const triedAt = (symbol: string) => this.entries.get(symbol)?.triedAt ?? 0;
    for (const symbol of due.sort((a, b) => triedAt(a) - triedAt(b))) {
      if (this.inFlight.size >= CFG.concurrency) break;
      if (!this.quota.hasRoom()) break;
      this.request(symbol, period, local);
    }
  }

  private request(symbol: string, period: number, local: number): void {
    const entry = this.entries.get(symbol) ?? { value: null, doneFor: -Infinity, triedAt: local };
    entry.triedAt = local;
    this.entries.set(symbol, entry);
    this.quota.take();
    this.inFlight.add(symbol);
    void this.opts.load(symbol)
      .then((value) => {
        entry.value = value;
        entry.doneFor = period;
      })
      .catch((error) => this.log.warn("long/short ratio: request failed", { symbol, error: String(error) }))
      .finally(() => this.inFlight.delete(symbol));
  }
}
