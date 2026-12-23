import { DEFAULTS } from "@/config/defaults";
import { classifyKlineMessage, klineStreamName } from "@/lib/exchange/binance/kline-stream";
import { consoleLogger, type Logger } from "@/lib/log";
import type { Candle, HtfTF, TF } from "@/lib/types";
import { backoffDelayMs, type WsManager } from "@/lib/ws/ws-manager";
import { mergeHistoryWithBuffer, mergeRepair, upsertCandle } from "./merge-candles";

const TF_MS: Record<TF | HtfTF, number> = {
  "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000, "1w": 604_800_000,
};

/**
 * What the header indicator shows: `live` green; `connecting` / `reconnecting` yellow; `disconnected`
 * (the socket keeps failing) and `error` (history cannot be loaded) red.
 */
export type FeedStatus = "connecting" | "live" | "reconnecting" | "disconnected" | "error";

/** The part of `WsManager` a feed uses, so a test or another transport can stand in. */
export type StreamClient = Pick<WsManager, "subscribe" | "onStatus" | "onReconnected" | "getStatus">;

export interface CandleFeedOptions {
  symbol: string;
  tf: TF | HtfTF;
  stream: StreamClient;
  /** Loads `limit` candles from REST, the last ones or, with `endTime`, those that opened at or before it. */
  fetchHistory: (limit: number, endTime?: number) => Promise<Candle[]>;
  /** Called once with the merged series, then never again for this feed. */
  onSnapshot: (candles: Candle[]) => void;
  /** Called with the whole series after a reconnect filled the gap (PRD §5 step 6). */
  onRepair: (candles: Candle[]) => void;
  /** Called with the whole series after older candles were prepended; `added` is how many. */
  onOlder: (candles: Candle[], added: number) => void;
  /** Called for each live event after the snapshot. */
  onUpdate: (candle: Candle) => void;
  onStatus: (status: FeedStatus) => void;
  /** Called with the arrival time of every kline event of this stream (feeds the «данные устарели» check). */
  onData?: (at: number) => void;
  /** Candles of the first history request (default `chart.historyBars`). */
  historyLimit?: number;
  log?: Logger;
}

/**
 * Candle loading flow of PRD §5 «Загрузка и обновление»: subscribe first and buffer events, then
 * load history, merge by openTime and go live. After a reconnect the last `ws.resyncCandles`
 * candles are reloaded and merged in (step 6). Failed history requests are retried with backoff.
 */
export class CandleFeed {
  private buffer = new Map<number, Candle>();
  private series: Candle[] | null = null;
  private repairing = false;
  private repairAfterSnapshot = false;
  private repairAgain = false;
  private historyFailed = false;
  private loadingOlder = false;
  private olderExhausted = false;
  private olderFailures = 0;
  private olderRetryAt = 0;
  /** Candle of the first live event since the subscription or the last reconnect; null before one came. */
  private firstLiveT: number | null = null;
  /** That event was compared with the last REST answer (`join`). */
  private joined = false;
  private stopped = false;
  private status: FeedStatus | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly cleanups: (() => void)[] = [];
  private readonly streamName: string;
  private readonly log: Logger;

  constructor(private readonly opts: CandleFeedOptions) {
    this.streamName = klineStreamName(opts.symbol, opts.tf);
    this.log = opts.log ?? consoleLogger;
  }

  start(): void {
    const { stream } = this.opts;
    this.cleanups.push(
      stream.subscribe("market", [this.streamName], (message) => this.handleMessage(message)),
      stream.onStatus((route) => route === "market" && this.emitStatus()),
      stream.onReconnected((route) => {
        if (route !== "market") return;
        this.firstLiveT = null;
        this.joined = false;
        this.startRepair();
      }),
    );
    this.emitStatus();
    void this.loadSnapshot();
  }

  /** The merged series as the chart shows it; null before the first snapshot. */
  candles(): Candle[] | null {
    return this.series;
  }

  /**
   * Scroll-left paging (PRD §5 step 5): loads `chart.olderPageBars` candles ending right before the
   * oldest loaded one. One request at a time; a short page means the start of trading and stops
   * further requests; a failed one is retried after a backoff pause, so a held scroll does not hammer REST.
   *
   * With `until` (ms) it loads everything back to that moment: larger pages, several at a time, added in one piece, because
   * a month of 5m candles would otherwise be 17 requests and redraws in a row. When a page fails, those after it are kept, so
   * the next try goes on from there. Resolves to whether nothing older exists.
   */
  async loadOlder(until?: number): Promise<boolean> {
    const first = this.series?.[0];
    if (!first || this.loadingOlder || this.olderExhausted || this.stopped || Date.now() < this.olderRetryAt) return this.olderExhausted;
    this.loadingOlder = true;
    const { olderPageBars, jumpPageBars, jumpParallel } = DEFAULTS.chart;
    const limit = until === undefined ? olderPageBars : jumpPageBars;
    const pages: Candle[][] = [];
    let failure: { reason: unknown } | undefined;
    try {
      if (until === undefined) pages.push(await this.opts.fetchHistory(limit, first.t - 1));
      else {
        const step = TF_MS[this.opts.tf];
        for (let end = first.t - 1, short = false; !short && !failure && end >= until;) {
          const ends: number[] = [];
          for (; ends.length < jumpParallel && end >= until; end -= limit * step) ends.push(end);
          const answers = await Promise.allSettled(ends.map((t) => this.opts.fetchHistory(limit, t)));
          if (this.stopped) return false;
          // newest first; what lies beyond a failed page would leave a hole
          for (const answer of answers) {
            if (answer.status === "rejected") {
              failure = answer;
              break;
            }
            pages.push(answer.value);
          }
          short = pages.some((page) => page.length < limit);
        }
      }
      if (this.stopped || this.series === null) return false;
      if (pages.some((page) => page.length < limit)) this.olderExhausted = true;
      // The series may have been repaired meanwhile; its oldest candle is the boundary now
      const boundary = this.series[0].t;
      const older = [...new Map(pages.flat().filter((c) => c.t < boundary).map((c) => [c.t, c])).values()]
        .sort((a, b) => a.t - b.t);
      if (older.length > 0) {
        this.series = [...older, ...this.series];
        this.opts.onOlder(this.series, older.length);
      }
      if (failure) throw failure.reason;
      this.olderFailures = 0;
    } catch (error) {
      if (this.stopped) return false;
      this.log.warn("candles: older history request failed", { symbol: this.opts.symbol, error: String(error) });
      this.olderRetryAt = Date.now() + backoffDelayMs(this.olderFailures++);
    } finally {
      this.loadingOlder = false;
    }
    return this.olderExhausted;
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }

  private emitStatus(): void {
    if (this.stopped) return;
    let status: FeedStatus;
    switch (this.opts.stream.getStatus("market")) {
      case "reconnecting": status = "reconnecting"; break;
      case "down": status = "disconnected"; break;
      case "open":
        status = this.historyFailed ? "error" : this.series === null ? "connecting" : this.repairing ? "reconnecting" : "live";
        break;
      default: status = this.historyFailed ? "error" : "connecting";
    }
    if (status === this.status) return;
    this.status = status;
    this.opts.onStatus(status);
  }

  /** Loads `limit` candles, retrying with backoff until it works or the feed stops. */
  private async fetchWithRetry(limit: number): Promise<Candle[] | null> {
    for (let attempt = 0; !this.stopped; attempt++) {
      try {
        const candles = await this.opts.fetchHistory(limit);
        this.historyFailed = false;
        return candles;
      } catch (error) {
        if (this.stopped) return null;
        this.log.warn("candles: history request failed, retrying", { symbol: this.opts.symbol, error: String(error) });
        this.historyFailed = true;
        this.emitStatus();
        await new Promise<void>((resolve) => {
          this.retryTimer = setTimeout(resolve, backoffDelayMs(attempt));
        });
      }
    }
    return null;
  }

  private async loadSnapshot(): Promise<void> {
    const history = await this.fetchWithRetry(this.opts.historyLimit ?? DEFAULTS.chart.historyBars);
    if (!history || this.stopped) return;
    const merged = mergeHistoryWithBuffer(history, [...this.buffer.values()]);
    this.buffer.clear();
    this.series = merged;
    this.opts.onSnapshot(merged);
    // The socket dropped and came back while the first history request was in flight
    if (this.repairAfterSnapshot) this.startRepair();
    else this.join(history.at(-1));
    this.emitStatus();
  }

  /**
   * The first live event meets the last candle of the newest REST answer. That answer may be older than the subscription
   * (its request leaves before the socket is open, on the first chart even before the page's scripts run): when a candle
   * closed in between, its last trades are in neither, so the last candles are loaded again.
   */
  private join(last: Candle | undefined): void {
    if (this.joined || this.firstLiveT === null) return;
    this.joined = true;
    if (last && this.firstLiveT > last.t) this.startRepair();
  }

  /** The socket came back: reload the last candles to close the hole the outage left. */
  private startRepair(): void {
    if (this.series === null) {
      this.repairAfterSnapshot = true;
      return;
    }
    if (this.repairing) {
      this.repairAgain = true; // another outage while a repair runs: its request may predate the gap
      return;
    }
    this.repairAfterSnapshot = false;
    this.repairing = true;
    this.buffer.clear();
    this.emitStatus();
    void this.fetchWithRetry(DEFAULTS.ws.resyncCandles).then((recent) => {
      if (!recent || this.stopped || this.series === null) return;
      this.series = mergeRepair(this.series, recent, [...this.buffer.values()]);
      this.buffer.clear();
      this.repairing = false;
      this.opts.onRepair(this.series);
      if (this.repairAgain) {
        this.repairAgain = false;
        this.startRepair();
      } else {
        this.join(recent.at(-1));
      }
      this.emitStatus();
    });
  }

  private handleMessage(message: unknown): void {
    if (this.stopped) return;
    const parsed = classifyKlineMessage(message);
    if (parsed.kind === "invalid") {
      this.log.warn("candles: invalid kline event skipped", { symbol: this.opts.symbol });
      return;
    }
    if (parsed.kind === "other") return;
    const { update } = parsed;
    if (update.symbol !== this.opts.symbol || update.tf !== this.opts.tf) return;
    this.opts.onData?.(Date.now());
    this.firstLiveT ??= update.candle.t;
    // during a repair its answer is what the event has to meet
    if (this.series !== null && !this.repairing) this.join(this.series.at(-1));
    if (this.series === null || this.repairing) this.buffer.set(update.candle.t, update.candle);
    if (this.series === null) return;
    // The chart can only update its newest bar; an older candle can only be a stale replay
    if (update.candle.t < (this.series.at(-1)?.t ?? 0)) return;
    this.series = upsertCandle(this.series, update.candle);
    this.opts.onUpdate(update.candle);
  }
}
