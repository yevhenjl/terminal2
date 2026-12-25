import { DEFAULTS } from "@/config/defaults";
import { CandleFeed, type StreamClient } from "@/lib/chart/candle-feed";
import type { Logger } from "@/lib/log";
import type { Candle, HtfTF, TF } from "@/lib/types";
import { findSloping, shownSloping, type FoundSloping, type SlopingLine } from "./sloping";

export interface SlopingFeedOptions {
  symbol: string;
  stream: StreamClient;
  fetchKlines: (tf: TF | HtfTF, limit: number, endTime?: number) => Promise<Candle[]>;
  /** Called with the lines to draw on every update of the 4h candles. */
  onChange: (lines: SlopingLine[]) => void;
  log?: Logger;
}

/** The Sloping Lines of one symbol: its 4h candles over REST and their live stream on the shared `/market` socket. */
export class SlopingFeed {
  private readonly feed: CandleFeed;
  // the lines change only when a 4h candle closes: found once per newest closed candle
  private found: { key: string; value: FoundSloping } | null = null;
  private stopped = false;

  constructor(private readonly opts: SlopingFeedOptions) {
    const emit = () => this.emit();
    this.feed = new CandleFeed({
      symbol: opts.symbol, tf: "4h", stream: opts.stream, historyLimit: DEFAULTS.levels.sloping.historyBars,
      fetchHistory: (limit, endTime) => opts.fetchKlines("4h", limit, endTime),
      onSnapshot: emit, onRepair: emit, onUpdate: emit, onOlder: () => {}, onStatus: () => {}, log: opts.log,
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
    const candles = this.feed.candles();
    const last = candles?.at(-1);
    if (this.stopped || !candles || !last) return;
    const closed = last.closed ? candles : candles.slice(0, -1);
    const key = `${closed.length}|${closed.at(-1)?.t}|${closed.at(-1)?.c}`;
    if (this.found?.key !== key) this.found = { key, value: findSloping(closed) };
    this.opts.onChange(shownSloping(this.found.value, candles, last.c));
  }
}
