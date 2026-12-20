import { DEFAULTS } from "@/config/defaults";
import { consoleLogger, type Logger } from "@/lib/log";

const CFG = DEFAULTS.warmup;
const WINDOW_MS = 60_000;
const MAX_RETRY_SEC = 300;

/** One warm-up job: loads the history of one symbol; `weight` is what its REST requests cost together. */
export interface WarmupJob {
  symbol: string;
  weight: number;
  /** Resolves true when the symbol is warm, false when a request failed (it is tried again later). */
  run: () => Promise<boolean>;
  /** Background work (the daily HTF Zones): waits behind every other job, even one added after it. */
  low?: boolean;
}

export interface WarmupQueueOptions {
  /** Binance's REQUEST_WEIGHT per minute as the limiter knows it now (2400 until exchangeInfo says otherwise). */
  weightLimit: () => number;
  /** What Binance last reported in `X-MBX-USED-WEIGHT-1M`, for the log. */
  usedWeight1m: () => number;
  now?: () => number;
  log?: Logger;
}

/**
 * The warm-up worker of PRD §10.3: symbols in priority order (the caller sorts them, largest turnover first),
 * `warmup.concurrency` requests in flight, and its own pace of `warmup.paceFrac` of the weight limit per any
 * 60 s, so ~500 symbols take ~3 minutes and the chart's requests always find room in the shared 50% budget
 * (the REST limiter enforces that 50% for everything together). Logs its progress with Binance's
 * `X-MBX-USED-WEIGHT-1M` every `warmup.logSec`.
 */
export class WarmupQueue {
  private queue: WarmupJob[] = [];
  private readonly queued = new Set<string>();
  private readonly running = new Set<string>();
  private spent: { at: number; weight: number }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private logTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  /** Failed jobs waiting for their retry: the warm-up is not done while there are any. */
  private retrying = 0;
  /** Failed attempts per symbol: the retry pause doubles with each (up to 5 min), only the first is a warning. */
  private readonly attempts = new Map<string, number>();
  private done = 0;
  private failed = 0;
  private maxUsed = 0;
  private readonly log: Logger;
  private readonly now: () => number;

  constructor(private readonly opts: WarmupQueueOptions) {
    this.log = opts.log ?? consoleLogger;
    this.now = opts.now ?? Date.now;
  }

  /** Adds jobs at the end, a normal job before any waiting low one (a symbol already waiting or loading is not added twice). */
  add(jobs: readonly WarmupJob[]): void {
    this.stopped = false;
    let added = 0;
    for (const job of jobs) {
      if (this.queued.has(job.symbol) || this.running.has(job.symbol)) continue;
      const firstLow = job.low ? -1 : this.queue.findIndex((j) => j.low);
      if (firstLow < 0) this.queue.push(job);
      else this.queue.splice(firstLow, 0, job);
      this.queued.add(job.symbol);
      added++;
    }
    if (added === 0) return; // nothing new: no new progress log (the Universe refresh calls this every minute)
    this.startLog();
    this.pump();
  }

  /** Drops waiting jobs whose symbol is no longer wanted. */
  retain(keep: (symbol: string) => boolean): void {
    this.queue = this.queue.filter((j) => {
      if (keep(j.symbol)) return true;
      this.queued.delete(j.symbol);
      this.attempts.delete(j.symbol);
      return false;
    });
  }

  has(symbol: string): boolean {
    return this.queued.has(symbol) || this.running.has(symbol);
  }

  pending(): number {
    return this.queue.length + this.running.size + this.retrying;
  }

  /** Weight the warm-up spent in the last 60 s. */
  spentLastMinute(): number {
    const now = this.now();
    return this.spent.reduce((sum, s) => (now - s.at < WINDOW_MS ? sum + s.weight : sum), 0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.logTimer) clearInterval(this.logTimer);
    this.timer = this.logTimer = null;
    this.queue = [];
    this.queued.clear();
    this.retrying = 0;
    this.attempts.clear();
  }

  private budget(): number {
    return this.opts.weightLimit() * CFG.paceFrac;
  }

  private pump(): void {
    if (this.stopped || this.timer) return;
    while (this.running.size < CFG.concurrency && this.queue.length > 0) {
      const job = this.queue[0];
      const now = this.now();
      this.spent = this.spent.filter((s) => now - s.at < WINDOW_MS);
      const used = this.spent.reduce((sum, s) => sum + s.weight, 0);
      const cost = Math.min(job.weight, this.budget());
      if (used + cost > this.budget()) {
        // wait until enough of the window has gone by
        let freed = used;
        let at = now + WINDOW_MS;
        for (const s of this.spent) {
          freed -= s.weight;
          if (freed + cost <= this.budget()) {
            at = s.at + WINDOW_MS;
            break;
          }
        }
        this.timer = setTimeout(() => {
          this.timer = null;
          this.pump();
        }, Math.max(1, at - now));
        return;
      }
      this.queue.shift();
      this.queued.delete(job.symbol);
      this.running.add(job.symbol);
      this.spent.push({ at: now, weight: cost });
      void this.execute(job);
    }
    if (this.queue.length === 0 && this.running.size === 0 && this.retrying === 0) this.finishLog();
  }

  private async execute(job: WarmupJob): Promise<void> {
    let ok = false;
    try {
      ok = await job.run();
    } catch (error) {
      const attempt = this.attempts.get(job.symbol) ?? 0;
      const fields = { symbol: job.symbol, attempt: attempt + 1, error: String(error) };
      if (attempt === 0) this.log.warn("warm-up: job failed", fields);
      else this.log.info("warm-up: job failed", fields);
    }
    this.running.delete(job.symbol);
    if (this.stopped) return;
    if (ok) {
      this.done++;
      this.attempts.delete(job.symbol);
    } else {
      this.failed++;
      const attempt = (this.attempts.get(job.symbol) ?? 0) + 1;
      this.attempts.set(job.symbol, attempt);
      // tried again at the end of the queue after a pause, so one dead symbol cannot hold the others up
      this.retrying++;
      setTimeout(() => {
        this.retrying = Math.max(0, this.retrying - 1);
        if (!this.stopped) this.add([job]);
      }, Math.min(CFG.retrySec * 2 ** (attempt - 1), MAX_RETRY_SEC) * 1000);
    }
    this.pump();
  }

  private startLog(): void {
    if (this.logTimer) return;
    this.done = this.failed = this.maxUsed = 0;
    this.logTimer = setInterval(() => this.report("warm-up: progress"), CFG.logSec * 1000);
  }

  private finishLog(): void {
    if (!this.logTimer) return;
    clearInterval(this.logTimer);
    this.logTimer = null;
    this.report("warm-up: done");
  }

  /** Progress plus Binance's own count of the IP's weight: the check of «≤ 50% of the limit» (PRD §10.3). */
  private report(message: string): void {
    const limit = this.opts.weightLimit();
    const used = this.opts.usedWeight1m();
    this.maxUsed = Math.max(this.maxUsed, used);
    const fields = {
      done: this.done, failed: this.failed, pending: this.pending(), warmupWeight1m: this.spentLastMinute(),
      usedWeight1m: used, maxUsedWeight1m: this.maxUsed, weightLimit1m: limit,
    };
    if (used > limit * CFG.maxWeightFrac) this.log.warn("warm-up: X-MBX-USED-WEIGHT-1M above the warm-up share", fields);
    else this.log.info(message, fields);
  }
}
