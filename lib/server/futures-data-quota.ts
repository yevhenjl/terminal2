import { DEFAULTS } from "@/config/defaults";

const FD = DEFAULTS.rest.futuresData;

/**
 * The share of Binance's `/futures/data/*` cap (1000 requests per 5 min and IP) one background queue may spend: at most
 * `maxFrac` of it by itself, and nothing while the whole process (charts included) is within `reserve` of the cap.
 */
export class FuturesDataQuota {
  /** When each of the queue's own requests was sent (local clock). */
  private sent: number[] = [];
  readonly cap5m: number;

  constructor(private readonly cfg: { maxFrac: number; reserve: number }, private readonly usedByAll: () => number) {
    this.cap5m = Math.floor(FD.limit * cfg.maxFrac);
  }

  hasRoom(): boolean {
    return this.used() < this.cap5m && this.usedByAll() < FD.limit - this.cfg.reserve;
  }

  /** Counts a request that goes out now. */
  take(): void {
    this.sent.push(Date.now());
  }

  /** The queue's own requests in the last 5 minutes. */
  used(): number {
    const from = Date.now() - FD.windowSec * 1000;
    while (this.sent.length > 0 && this.sent[0] <= from) this.sent.shift();
    return this.sent.length;
  }
}
