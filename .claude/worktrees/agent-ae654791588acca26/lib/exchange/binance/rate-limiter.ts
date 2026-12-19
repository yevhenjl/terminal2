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
  weightLimit1m: number;
  queued: number;
  futuresData: { used: number; limit: number; windowSec: number };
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

/**
 * Server-side REST limiter (PRD §15 «Надёжность»): a token bucket by weight refilled at
 * limit/60 per second, a sliding window for `/futures/data/*` (1000 per 5 min), a queue,
 * a pause on 429 and a full stop on 418.
 */
export class RestLimiter {
  private weightLimit: number = CFG.weightLimit1m;
  private tokens: number = CFG.weightLimit1m;
  private refilledAt: number | null = null;
  private usedWeight1m = 0;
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
    this.refill(Date.now());
    this.tokens = Math.min(this.tokens + (weight.limit - this.weightLimit), weight.limit);
    this.weightLimit = weight.limit;
    this.process();
  }

  /** Resolves when the request may be sent; rejects with `RestBannedError` during an IP ban. */
  acquire(weight: number, kind: RequestKind = "weighted"): Promise<void> {
    return new Promise((resolve, reject) => {
      this.queue.push({ weight: Math.min(weight, this.weightLimit), kind, resolve, reject });
      this.process();
    });
  }

  /** Tracks `X-MBX-USED-WEIGHT-1M`: when Binance counts more than we do, the bucket shrinks to match. */
  recordResponse(headers: Headers): void {
    const raw = headers.get(HEADER);
    if (raw === null) return;
    const used = Number(raw);
    if (!Number.isFinite(used)) return;
    this.usedWeight1m = used;
    this.refill(Date.now());
    this.tokens = Math.min(this.tokens, this.weightLimit - used);
  }

  /** 429: wait `Retry-After`. 418: stop all REST until the ban ends and fail what is queued. */
  onRateLimited(status: 429 | 418, retryAfterSec: number | null): void {
    const now = Date.now();
    const given = retryAfterSec !== null && retryAfterSec > 0 ? retryAfterSec : null;
    if (status === 418) {
      this.bannedUntil = Math.max(this.bannedUntil, now + (given ?? CFG.banDefaultSec) * 1000);
    } else {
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
      usedWeight1m: this.usedWeight1m,
      weightLimit1m: this.weightLimit,
      queued: this.queue.length,
      futuresData: {
        used: this.futuresDataAt.length, limit: CFG.futuresData.limit, windowSec: CFG.futuresData.windowSec,
      },
    };
  }

  private refill(now: number): void {
    if (this.refilledAt !== null) {
      this.tokens = Math.min(this.weightLimit, this.tokens + ((now - this.refilledAt) * this.weightLimit) / 60_000);
    }
    this.refilledAt = now;
  }

  private pruneFuturesData(now: number): void {
    const windowMs = CFG.futuresData.windowSec * 1000;
    while (this.futuresDataAt.length > 0 && now - this.futuresDataAt[0] >= windowMs) this.futuresDataAt.shift();
  }

  /** Milliseconds until `w` may go (0 = now), assuming no ban or pause. */
  private waitMs(w: Waiter, now: number): number {
    if (w.kind === "futuresData") {
      if (this.futuresDataAt.length < CFG.futuresData.limit) return 0;
      return this.futuresDataAt[0] + CFG.futuresData.windowSec * 1000 - now;
    }
    if (this.tokens >= w.weight) return 0;
    return Math.ceil(((w.weight - this.tokens) * 60_000) / this.weightLimit);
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

    this.refill(now);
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
      else this.tokens -= w.weight;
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
