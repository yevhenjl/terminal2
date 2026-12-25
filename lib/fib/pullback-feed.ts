import { DEFAULTS } from "@/config/defaults";
import { CandleFeed, type StreamClient } from "@/lib/chart/candle-feed";
import type { Logger } from "@/lib/log";
import type { ImpulseMode } from "@/lib/screener/impulse";
import type { Candle, HtfTF, TF } from "@/lib/types";
import { impulsePullback, type ImpulsePullback } from "./impulse-pullback";

const { historyMin } = DEFAULTS.fib.pullback;

export interface PullbackFeedOptions {
  symbol: string;
  mode: ImpulseMode;
  stream: StreamClient;
  fetchKlines: (tf: TF | HtfTF, limit: number, endTime?: number) => Promise<Candle[]>;
  tickSize: () => string;
  /** The grid whenever the price has moved; null while there is no Impulse. */
  onChange: (grid: ImpulsePullback | null) => void;
  log?: Logger;
}

/** «Откат импульса» of one symbol: its last 1m candles over REST and their live stream on the shared `/market` socket. */
export class PullbackFeed {
  private readonly feed: CandleFeed;
  /** What the last grid was made of: most updates change the volume only. */
  private last = "";
  private stopped = false;

  constructor(private readonly opts: PullbackFeedOptions) {
    const again = () => { this.last = ""; this.emit(); };
    this.feed = new CandleFeed({
      symbol: opts.symbol, tf: "1m", stream: opts.stream, historyLimit: historyMin,
      fetchHistory: (limit, endTime) => opts.fetchKlines("1m", limit, endTime),
      onSnapshot: again, onRepair: again, onUpdate: () => this.emit(), onOlder: () => {}, onStatus: () => {}, log: opts.log,
    });
  }

  start(): void {
    this.feed.start();
  }

  stop(): void {
    this.stopped = true;
    this.feed.stop();
  }

  private emit(): void {
    const candles = this.feed.candles()?.slice(-historyMin);
    const newest = candles?.at(-1);
    if (this.stopped || !candles || !newest) return;
    const tick = this.opts.tickSize();
    const key = [newest.t, newest.o, newest.h, newest.l, newest.c, tick].join("|");
    if (key === this.last) return;
    this.last = key;
    this.opts.onChange(impulsePullback(candles, this.opts.mode, tick));
  }
}
