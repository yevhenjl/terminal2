import { DEFAULTS } from "@/config/defaults";
import { consoleLogger, type Logger } from "@/lib/log";

export interface ClockState {
  /** Exchange clock minus ours, in ms (positive: the exchange is ahead); null before the first sync. */
  offsetMs: number | null;
  /** Round trip of the sample the offset came from, ms: the offset is uncertain by about half of it. */
  rttMs: number | null;
  syncedAt: number | null;
  /** True when |offset| is above `rest.clockWarnMs` (PRD §15). */
  warning: boolean;
}

/** One answer of the exchange clock with the moments the request left and its answer came back (our clock). */
export interface TimeSample {
  exchangeTime: number;
  sentAt: number;
  receivedAt: number;
}

export interface ClockSyncOptions {
  /**
   * The exchange time in ms (server: `GET /fapi/v1/time`; browser: our `/api/time`). A plain number is timed
   * around the call; a `TimeSample` brings its own send and receive times (e.g. leaving out a queue wait).
   */
  fetchTime: () => Promise<number | TimeSample>;
  /** Requests per sync; the one with the shortest round trip gives the offset. */
  samples?: number;
  log?: Logger;
}

/**
 * Offset of this process's clock against the exchange (PRD §2): measured at start and every
 * `rest.clockSyncMin` minutes, taking the middle of the round trip as the moment the exchange
 * answered. Each sync makes `rest.clockSamples` requests in a row and keeps the one with the shortest
 * round trip: a single slow answer (a busy event loop, a Wi-Fi spike, a new TLS connection) is not
 * symmetric and shifted the offset by hundreds of ms in the 24 h run. Used by the server and the browser
 * alike, with a different `fetchTime`.
 */
export class ClockSync {
  private offsetMs: number | null = null;
  private rttMs: number | null = null;
  private syncedAt: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inflight: Promise<void> | null = null;
  private readonly log: Logger;

  constructor(private readonly opts: ClockSyncOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  /** One sync at a time: a call during a sync joins it (start, the timer and `/api/time` can all ask at once). */
  sync(): Promise<void> {
    this.inflight ??= this.runSync().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async runSync(): Promise<void> {
    const count = Math.max(1, this.opts.samples ?? DEFAULTS.rest.clockSamples);
    let best: TimeSample | null = null;
    let lastError: unknown = null;
    for (let i = 0; i < count; i++) {
      try {
        const sample = await this.measure();
        if (!best || sample.receivedAt - sample.sentAt < best.receivedAt - best.sentAt) best = sample;
      } catch (error) {
        lastError = error;
      }
    }
    if (!best) {
      this.log.warn("clock: sync failed, keeping the last offset", { error: String(lastError) });
      return;
    }
    this.offsetMs = best.exchangeTime - (best.sentAt + best.receivedAt) / 2;
    this.rttMs = best.receivedAt - best.sentAt;
    this.syncedAt = best.receivedAt;
  }

  private async measure(): Promise<TimeSample> {
    const sentAt = Date.now();
    const answer = await this.opts.fetchTime();
    if (typeof answer === "number") return { exchangeTime: answer, sentAt, receivedAt: Date.now() };
    return answer;
  }

  /** Syncs now and then on the configured interval. */
  start(): void {
    if (this.timer) return;
    void this.sync();
    this.timer = setInterval(() => void this.sync(), DEFAULTS.rest.clockSyncMin * 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  state(): ClockState {
    return {
      offsetMs: this.offsetMs,
      rttMs: this.rttMs,
      syncedAt: this.syncedAt,
      warning: this.offsetMs !== null && Math.abs(this.offsetMs) > DEFAULTS.rest.clockWarnMs,
    };
  }

  /** Current exchange time according to the last measured offset. */
  exchangeNow(): number {
    return Date.now() + (this.offsetMs ?? 0);
  }
}
