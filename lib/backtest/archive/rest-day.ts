import { DEFAULTS } from "@/config/defaults";
import { klinesWeight, parseKlineRows } from "@/lib/exchange/binance/klines";
import { restLimiter } from "@/lib/exchange/binance/rate-limiter";
import { fetchBinance, type BinanceResult } from "@/lib/exchange/binance/rest";
import type { Candle } from "@/lib/types";
import { DAY_MS, INTERVAL_MS, type ArchiveInterval } from "./files";

const CFG = DEFAULTS.backtest.archive;
const WINDOW_MS = 60_000;
const UNKNOWN_SYMBOL = new Set([-1121, -1122]);

export interface RestDaysOptions {
  request?: (params: Record<string, string>, weight: number) => Promise<BinanceResult>;
  weightLimit?: () => number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Closed candles of the days the archive does not have yet, over `/fapi/v1/klines` and the shared limiter. A day of 1m
 * costs a request of `limit` 1440 (weight 10, as 1500 does), so a backtest of 50 coins would push the screener out of the
 * limiter's queue: one request at a time, and at most `restPaceFrac` of the weight limit in any minute.
 */
export class RestDays {
  private spent: { at: number; weight: number }[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: RestDaysOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  /** The closed candles of one UTC day; empty when Binance has none or does not know the symbol (any more). */
  load(symbol: string, interval: ArchiveInterval, day: number): Promise<Candle[]> {
    const result = this.queue.then(() => this.request(symbol, interval, day));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async request(symbol: string, interval: ArchiveInterval, day: number): Promise<Candle[]> {
    const limit = DAY_MS / INTERVAL_MS[interval];
    const weight = klinesWeight(limit);
    const params = { symbol, interval, startTime: String(day), endTime: String(day + DAY_MS - 1), limit: String(limit) };
    for (let attempt = 1; ; attempt++) {
      await this.pace(weight);
      const result = await (this.opts.request ?? ((p, w) => fetchBinance("/fapi/v1/klines", p, { weight: w })))(params, weight);
      if (result.ok) {
        const rows = parseKlineRows(await result.response.json(), result.sentAt - CFG.clockMarginSec * 1000);
        return rows.filter((c) => c.closed && c.t >= day && c.t < day + DAY_MS);
      }
      const { status, headers } = result.error;
      // `status` is Binance's own answer, when it was a refusal and not a limit
      const refusal = (await result.error.json().catch(() => ({}))) as { status?: number; code?: number };
      if (refusal.code !== undefined && UNKNOWN_SYMBOL.has(refusal.code)) return [];
      // 418 is a ban of the IP: whoever asks on makes it longer. A 4xx (451: a blocked country) will not change either
      const final = status === 418 || (refusal.status !== undefined && refusal.status < 500);
      if (final || attempt >= CFG.attempts) throw new Error(`klines ${symbol} ${interval} answered ${refusal.status ?? status}`);
      await this.sleep(Math.max(Number(headers.get("Retry-After")) || 0, CFG.retrySec * 2 ** (attempt - 1)) * 1000);
    }
  }

  private async pace(weight: number): Promise<void> {
    const budget = (this.opts.weightLimit ?? (() => restLimiter.state().weightLimit1m))() * CFG.restPaceFrac;
    for (;;) {
      const now = this.now();
      this.spent = this.spent.filter((s) => now - s.at < WINDOW_MS);
      const used = this.spent.reduce((sum, s) => sum + s.weight, 0);
      if (this.spent.length === 0 || used + weight <= budget) break;
      await this.sleep(this.spent[0].at + WINDOW_MS - now);
    }
    this.spent.push({ at: this.now(), weight });
  }
}
