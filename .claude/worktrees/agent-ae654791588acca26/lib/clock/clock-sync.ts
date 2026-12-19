import { DEFAULTS } from "@/config/defaults";
import { consoleLogger, type Logger } from "@/lib/log";

export interface ClockState {
  /** Exchange clock minus ours, in ms (positive: the exchange is ahead); null before the first sync. */
  offsetMs: number | null;
  syncedAt: number | null;
  /** True when |offset| is above `rest.clockWarnMs` (PRD §15). */
  warning: boolean;
}

export interface ClockSyncOptions {
  /** Returns the exchange time in ms (server: `GET /fapi/v1/time`; browser: our `/api/time`). */
  fetchTime: () => Promise<number>;
  log?: Logger;
}

/**
 * Offset of this process's clock against the exchange (PRD §2): measured at start and every
 * `rest.clockSyncMin` minutes, taking the middle of the round trip as the moment the exchange
 * answered. Used by the server and the browser alike, with a different `fetchTime`.
 */
export class ClockSync {
  private offsetMs: number | null = null;
  private syncedAt: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly log: Logger;

  constructor(private readonly opts: ClockSyncOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  async sync(): Promise<void> {
    const sentAt = Date.now();
    try {
      const exchangeTime = await this.opts.fetchTime();
      const receivedAt = Date.now();
      this.offsetMs = exchangeTime - (sentAt + receivedAt) / 2;
      this.syncedAt = receivedAt;
    } catch (error) {
      this.log.warn("clock: sync failed, keeping the last offset", { error: String(error) });
    }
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
      syncedAt: this.syncedAt,
      warning: this.offsetMs !== null && Math.abs(this.offsetMs) > DEFAULTS.rest.clockWarnMs,
    };
  }

  /** Current exchange time according to the last measured offset. */
  exchangeNow(): number {
    return Date.now() + (this.offsetMs ?? 0);
  }
}
