import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";

/** One entry of `exchangeInfo.rateLimits`. */
export interface RateLimit {
  rateLimitType: string;
  interval: string;
  intervalNum: number;
  limit: number;
}

const rateLimits = z.object({
  rateLimits: z.array(z.object({
    rateLimitType: z.string(), interval: z.string(), intervalNum: z.number(), limit: z.number(),
  })),
});

/** `rateLimits` of an exchangeInfo response; empty when absent or malformed (the defaults then stay). */
export function parseRateLimits(raw: unknown): RateLimit[] {
  const parsed = rateLimits.safeParse(raw);
  return parsed.success ? parsed.data.rateLimits : [];
}

/** `weighted`: counted by weight in the per-minute bucket. `futuresData`: `/futures/data/*`, weight 0, own 5-minute cap. */
export type RequestKind = "weighted" | "futuresData";

export type RestStatus = "ok" | "paused" | "banned";

export interface RestState {
  status: RestStatus;
  /** Seconds until requests flow again; 0 when `status` is `ok`. */
  retryAfterSec: number;
  resumeAt: number | null;
  /** Last `X-MBX-USED-WEIGHT-1M` Binance reported. */
  usedWeight1m: number;
  /** Binance's REQUEST_WEIGHT limit per minute. */
  weightLimit1m: number;
  /** What we allow ourselves per minute: `weightLimit1m` × `rest.budgetFrac` (PRD §15: at most 50%). */
  budget1m: number;
  queued: number;
  futuresData: { used: number; limit: number; windowSec: number };
  /** Highest `X-MBX-USED-WEIGHT-1M` Binance reported since the process started (the 24 h run checks it, PRD §15). */
  peakUsedWeight1m: number;
  /** HTTP 418 (IP ban) and 429 answers since the process started. */
  bans418: number;
  rateLimited429: number;
}

/** Thrown to requests that hit an IP ban (HTTP 418): REST is stopped completely until it expires. */
export class RestBannedError extends Error {
  constructor(readonly retryAfterSec: number) {
    super(`Binance banned this IP; REST is stopped for ${retryAfterSec} s`);
  }
}

interface Waiter {
  weight: number;
  kind: RequestKind;
  resolve: () => void;
  reject: (error: unknown) => void;
}

const HEADER = "x-mbx-used-weight-1m";
const CFG = DEFAULTS.rest;
const WINDOW_MS = 60_000;

/**
 * Server-side REST limiter (PRD §15 «Надёжность»): the weight spent in any 60 s window stays
 * within the budget (`rest.budgetFrac` of the Binance limit, 50%); a sliding window for
 * `/futures/data/*` (1000 per 5 min), a queue, a pause on 429 and a full stop on 418.
 *
 * The weight window is a log, not a token bucket: a bucket with capacity = budget would let a
 * burst after idle plus a minute of refill reach twice the budget inside one Binance minute.
 * What Binance itself reports in `X-MBX-USED-WEIGHT-1M` (other consumers of the IP) counts too,
 * for the 60 s after the response.
 */
export class RestLimiter {
  private weightLimit: number = CFG.weightLimit1m;
  private spent: { at: number; weight: number }[] = [];
  private reported: { at: number; used: number } | null = null;
  private usedWeight1m = 0;
  private peakUsedWeight1m = 0;
  private bans418 = 0;
  private rateLimited429 = 0;
  private futuresDataAt: number[] = [];
  private pausedUntil = 0;
  private bannedUntil = 0;
  private queue: Waiter[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Reads the REQUEST_WEIGHT / 1 MINUTE limit from `exchangeInfo.rateLimits`. */
  configure(rateLimits: readonly RateLimit[]): void {
    const weight = rateLimits.find(
      (l) => l.rateLimitType === "REQUEST_WEIGHT" && l.interval === "MINUTE" && l.intervalNum === 1,
    );
    if (!weight || !(weight.limit > 0)) return;
    this.weightLimit = weight.limit;
    this.process();
  }

  /** Weight we may spend per minute. */
  private get budget(): number {
    return this.weightLimit * CFG.budgetFrac;
  }

  /** Resolves when the request may be sent; rejects with `RestBannedError` during an IP ban. */
  acquire(weight: number, kind: RequestKind = "weighted"): Promise<void> {
    return new Promise((resolve, reject) => {
      this.queue.push({ weight, kind, resolve, reject });
      this.process();
    });
  }

  /** Tracks `X-MBX-USED-WEIGHT-1M`: Binance may count more than we do (other consumers of the IP). */
  recordResponse(headers: Headers): void {
    const raw = headers.get(HEADER);
    if (raw === null) return;
    const used = Number(raw);
    if (!Number.isFinite(used)) return;
    this.usedWeight1m = used;
    this.peakUsedWeight1m = Math.max(this.peakUsedWeight1m, used);
    this.reported = { at: Date.now(), used };
    this.process();
  }

  /** 429: wait `Retry-After`. 418: stop all REST until the ban ends and fail what is queued. */
  onRateLimited(status: 429 | 418, retryAfterSec: number | null): void {
    const now = Date.now();
    const given = retryAfterSec !== null && retryAfterSec > 0 ? retryAfterSec : null;
    if (status === 418) {
      this.bans418++;
      this.bannedUntil = Math.max(this.bannedUntil, now + (given ?? CFG.banDefaultSec) * 1000);
    } else {
      this.rateLimited429++;
      this.pausedUntil = Math.max(this.pausedUntil, now + (given ?? CFG.defaultBackoffSec) * 1000);
    }
    this.process();
  }

  state(): RestState {
    const now = Date.now();
    this.pruneFuturesData(now);
    const banned = now < this.bannedUntil;
    const paused = !banned && now < this.pausedUntil;
    const resumeAt = banned ? this.bannedUntil : paused ? this.pausedUntil : null;
    return {
      status: banned ? "banned" : paused ? "paused" : "ok",
      retryAfterSec: resumeAt === null ? 0 : Math.ceil((resumeAt - now) / 1000),
      resumeAt,
      // Binance's number is about the minute it was reported in: older than that, it says nothing any more
      usedWeight1m: this.reported && now - this.reported.at < WINDOW_MS ? this.usedWeight1m : 0,
      weightLimit1m: this.weightLimit,
      budget1m: this.budget,
      queued: this.queue.length,
      futuresData: {
        used: this.futuresDataAt.length, limit: CFG.futuresData.limit, windowSec: CFG.futuresData.windowSec,
      },
      peakUsedWeight1m: this.peakUsedWeight1m,
      bans418: this.bans418,
      rateLimited429: this.rateLimited429,
    };
  }

  private pruneFuturesData(now: number): void {
    const windowMs = CFG.futuresData.windowSec * 1000;
    while (this.futuresDataAt.length > 0 && now - this.futuresDataAt[0] >= windowMs) this.futuresDataAt.shift();
  }

  private pruneSpent(now: number): void {
    while (this.spent.length > 0 && now - this.spent[0].at >= WINDOW_MS) this.spent.shift();
    if (this.reported && now - this.reported.at >= WINDOW_MS) this.reported = null;
  }

  /**
   * Weight counted against the budget at `at`, looking only at what is still inside the window then:
   * ours, or what Binance last reported plus what we spent after that, whichever is more.
   */
  private usedAt(at: number): number {
    const reported = this.reported && this.reported.at + WINDOW_MS > at ? this.reported : null;
    let own = 0;
    let sinceReport = 0;
    for (const s of this.spent) {
      if (s.at + WINDOW_MS <= at) continue;
      own += s.weight;
      if (reported && s.at >= reported.at) sinceReport += s.weight;
    }
    return Math.max(own, reported ? reported.used + sinceReport : 0);
  }

  /** What `w` spends: its weight, at most the whole budget (which `configure` may have lowered since it queued). */
  private cost(w: Waiter): number {
    return Math.min(w.weight, this.budget);
  }

  /** Milliseconds until `w` may go (0 = now), assuming no ban or pause. */
  private waitMs(w: Waiter, now: number): number {
    if (w.kind === "futuresData") {
      if (this.futuresDataAt.length < CFG.futuresData.limit) return 0;
      return this.futuresDataAt[0] + CFG.futuresData.windowSec * 1000 - now;
    }
    if (w.weight === 0) return 0;
    const room = this.budget - this.cost(w);
    if (this.usedAt(now) <= room) return 0;
    // the used weight only falls when an entry leaves the window: try those moments in order
    const leaves = this.spent.map((s) => s.at + WINDOW_MS);
    if (this.reported) leaves.push(this.reported.at + WINDOW_MS);
    leaves.sort((a, b) => a - b);
    const at = leaves.find((t) => this.usedAt(t) <= room) ?? now + WINDOW_MS;
    return Math.max(1, at - now);
  }

  private process(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const now = Date.now();

    if (now < this.bannedUntil) {
      const error = new RestBannedError(Math.ceil((this.bannedUntil - now) / 1000));
      const queued = this.queue;
      this.queue = [];
      for (const w of queued) w.reject(error);
      return;
    }
    if (now < this.pausedUntil) {
      if (this.queue.length > 0) this.timer = setTimeout(() => this.process(), this.pausedUntil - now);
      return;
    }

    this.pruneSpent(now);
    this.pruneFuturesData(now);
    let wake = Infinity;
    const blocked = new Set<RequestKind>(); // per kind, requests keep their order
    for (const w of [...this.queue]) {
      if (blocked.has(w.kind)) continue;
      const wait = this.waitMs(w, now);
      if (wait > 0) {
        blocked.add(w.kind);
        wake = Math.min(wake, wait);
        continue;
      }
      if (w.kind === "futuresData") this.futuresDataAt.push(now);
      else if (w.weight > 0) this.spent.push({ at: now, weight: this.cost(w) });
      this.queue.splice(this.queue.indexOf(w), 1);
      w.resolve();
    }
    if (Number.isFinite(wake)) this.timer = setTimeout(() => this.process(), wake);
  }
}

/** One limiter per process, shared by every route handler (also across Next.js module instances). */
const KEY = Symbol.for("scalp-terminal.rest-limiter");
type WithLimiter = typeof globalThis & { [KEY]?: RestLimiter };
export const restLimiter: RestLimiter = ((globalThis as WithLimiter)[KEY] ??= new RestLimiter());
