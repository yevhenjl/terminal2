import { DEFAULTS } from "@/config/defaults";
import { tfMs } from "@/lib/chart/countdown";
import { consoleLogger, type Logger } from "@/lib/log";
import type { OIPoint } from "@/lib/types";

const CFG = DEFAULTS.candidates.oiFallback;
const FD = DEFAULTS.rest.futuresData;
const MIN = 60_000;

export interface OiFallbackOptions {
  /** Focus and Candidates as of now, most important first (Focus leads): the symbols that deserve OI. */
  wanted: () => string[];
  /** True when the symbol has no Bybit contract (its OI change then comes from here). */
  absentOnBybit: (symbol: string) => boolean;
  /** `openInterestHist` period=5m limit=13 of a symbol, points aligned to the candle grid (t = candle open). */
  load: (symbol: string) => Promise<OIPoint[]>;
  /** `/futures/data/*` requests of the whole process in the current 5-minute window (charts included). */
  futuresDataUsed: () => number;
  /** Exchange time, ms. */
  now: () => number;
  log?: Logger;
}

export interface OiFallbackState {
  /** Symbols the fallback follows now. */
  symbols: string[];
  /** Its own `/futures/data` requests in the last 5 minutes, and the most it allows itself. */
  requests5m: number;
  cap5m: number;
}

/**
 * OI fallback for Candidates without a Bybit match (PRD §10.3): `openInterestHist` period=5m limit=13 for each,
 * once per 5m period, through a queue that keeps its own requests within `maxFrac` of Binance's `/futures/data`
 * cap (1000 per 5 min) and stops while the whole IP is near that cap. The OI change is Binance's own, in coins,
 * between closed 5m points, so it lags the Bybit live value by up to one period.
 */
export class OiFallback {
  private readonly points = new Map<string, OIPoint[]>();
  private readonly lastTry = new Map<string, number>();
  /** The newest period a successful answer covered: a symbol whose answer lacks that point (Binance skips periods
   * without trades) is not asked again until the next period. */
  private readonly doneFor = new Map<string, number>();
  /** The period whose point a successful answer lacked once already. */
  private readonly missed = new Map<string, number>();
  private readonly inFlight = new Set<string>();
  /** When each of our own requests was sent (local clock), for the 5-minute window. */
  private sent: number[] = [];
  private followed: string[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly log: Logger;
  private readonly periodMs = tfMs(CFG.period);
  readonly cap5m = Math.floor(FD.limit * CFG.maxFrac);

  constructor(private readonly opts: OiFallbackOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  /** Idempotent. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * ΔOI over `minutes` in percent from the last two points that far apart, or null: not followed, no answer yet,
   * the newest point is stale, or the older point is missing (Binance skips periods without trades).
   */
  changePct(symbol: string, minutes: number): number | null {
    const points = this.points.get(symbol);
    const last = points?.at(-1);
    if (!points || !last) return null;
    // the point at t is the value at the candle's close, t + period
    if (this.opts.now() - (last.t + this.periodMs) > CFG.staleMin * MIN) return null;
    const before = points.find((p) => p.t === last.t - minutes * MIN);
    if (!before || before.oi <= 0) return null;
    return (last.oi / before.oi - 1) * 100;
  }

  state(): OiFallbackState {
    this.prune(Date.now());
    return { symbols: [...this.followed], requests5m: this.sent.length, cap5m: this.cap5m };
  }

  /** Once a second: follow the wanted symbols that Bybit lacks and ask for those whose newest point is due. */
  tick(): void {
    try {
      this.step();
    } catch (error) {
      this.log.warn("oi fallback: tick failed", { error: String(error) });
    }
  }

  private step(): void {
    const local = Date.now();
    this.prune(local);
    this.followed = this.opts.wanted().filter((s) => this.safeAbsent(s));
    const keep = new Set(this.followed);
    for (const symbol of [...this.points.keys()]) if (!keep.has(symbol)) this.points.delete(symbol);
    for (const symbol of [...this.lastTry.keys()]) if (!keep.has(symbol)) this.lastTry.delete(symbol);
    for (const symbol of [...this.doneFor.keys()]) if (!keep.has(symbol)) this.doneFor.delete(symbol);
    for (const symbol of [...this.missed.keys()]) if (!keep.has(symbol)) this.missed.delete(symbol);

    const now = this.opts.now();
    // the newest point that should exist: the period that closed at least publishDelaySec ago
    const expectedT = Math.floor((now - CFG.publishDelaySec * 1000) / this.periodMs) * this.periodMs - this.periodMs;
    for (const symbol of this.followed) {
      if (this.inFlight.size >= CFG.concurrency) break;
      if (this.inFlight.has(symbol)) continue;
      const newest = this.points.get(symbol)?.at(-1)?.t ?? -Infinity;
      if (newest >= expectedT || (this.doneFor.get(symbol) ?? -Infinity) >= expectedT) continue;
      if (local - (this.lastTry.get(symbol) ?? -Infinity) < CFG.retrySec * 1000) continue;
      if (!this.hasRoom()) break;
      this.request(symbol, local, expectedT);
    }
  }

  private hasRoom(): boolean {
    if (this.sent.length >= this.cap5m) return false;
    return this.opts.futuresDataUsed() < FD.limit - CFG.reserve;
  }

  private request(symbol: string, local: number, expectedT: number): void {
    this.sent.push(local);
    this.lastTry.set(symbol, local);
    this.inFlight.add(symbol);
    void this.opts.load(symbol)
      .then((points) => {
        if (!this.followed.includes(symbol)) return;
        this.points.set(symbol, points);
        // Without the expected point the period is either not published yet or skipped (no trades): one more try
        // after retrySec, then the symbol waits for the next period instead of costing a request every 30 s
        const missed = this.missed.get(symbol);
        if ((points.at(-1)?.t ?? -Infinity) >= expectedT || missed === expectedT) {
          this.doneFor.set(symbol, expectedT);
          this.missed.delete(symbol);
        } else {
          this.missed.set(symbol, expectedT);
        }
      })
      .catch((error) => this.log.warn("oi fallback: openInterestHist failed", { symbol, error: String(error) }))
      .finally(() => this.inFlight.delete(symbol));
  }

  private safeAbsent(symbol: string): boolean {
    try {
      return this.opts.absentOnBybit(symbol);
    } catch {
      return false;
    }
  }

  private prune(local: number): void {
    const from = local - FD.windowSec * 1000;
    let i = 0;
    while (i < this.sent.length && this.sent[i] <= from) i++;
    if (i > 0) this.sent = this.sent.slice(i);
  }
}
