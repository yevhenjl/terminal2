import { DEFAULTS } from "@/config/defaults";
import { CandleFeed, type StreamClient } from "@/lib/chart/candle-feed";
import type { Logger } from "@/lib/log";
import type { Candle, HtfTF, TF } from "@/lib/types";
import { findBlocks, findBreaks, findEquals, shownStructure, trendSide, type StructureModel } from "./structure";

const HISTORY = DEFAULTS.levels.structure.historyBars;
type StructureTf = keyof typeof HISTORY;
const TFS = Object.keys(HISTORY) as StructureTf[];

export interface StructureFeedOptions {
  symbol: string;
  stream: StreamClient;
  fetchKlines: (tf: TF | HtfTF, limit: number, endTime?: number) => Promise<Candle[]>;
  /** Called with the layer to draw on every update of its candles; what a timeframe gives is left out until it has loaded. */
  onChange: (model: StructureModel) => void;
  log?: Logger;
}

/** «Структура» of one symbol: its 15m, 1h, 4h and 1d candles over REST and their live streams on the shared `/market` socket. */
export class StructureFeed {
  private readonly feeds: Record<StructureTf, CandleFeed>;
  // what is found changes only when a candle closes: once per newest closed candle of the timeframe
  private readonly found = new Map<string, { key: string; value: unknown }>();
  private stopped = false;

  constructor(opts: StructureFeedOptions) {
    const emit = () => {
      const model = this.model();
      if (!this.stopped && model) opts.onChange(model);
    };
    this.feeds = Object.fromEntries(TFS.map((tf) => [tf, new CandleFeed({
      symbol: opts.symbol, tf, stream: opts.stream, historyLimit: HISTORY[tf],
      fetchHistory: (limit, endTime) => opts.fetchKlines(tf, limit, endTime),
      onSnapshot: emit, onRepair: emit, onUpdate: emit, onOlder: () => {}, onStatus: () => {}, log: opts.log,
    })])) as Record<StructureTf, CandleFeed>;
  }

  start(): void {
    for (const tf of TFS) this.feeds[tf].start();
  }

  stop(): void {
    this.stopped = true;
    for (const tf of TFS) this.feeds[tf].stop();
  }

  private model(): StructureModel | null {
    const price = TFS.map((tf) => this.feeds[tf].candles()?.at(-1)?.c).find((c) => c !== undefined);
    if (price === undefined) return null;
    return shownStructure({
      equals: this.once("equals", "15m", findEquals), breaks: this.once("breaks", "15m", findBreaks), blocks: this.once("blocks", "1h", findBlocks),
      h4: this.once("h4", "4h", trendSide), d1: this.once("d1", "1d", trendSide), h1: this.closed("1h"),
    }, price);
  }

  private closed(tf: StructureTf): Candle[] {
    const candles = this.feeds[tf].candles() ?? [];
    return candles.at(-1)?.closed === false ? candles.slice(0, -1) : candles;
  }

  private once<T>(name: string, tf: StructureTf, find: (closed: Candle[]) => T): T {
    const closed = this.closed(tf);
    const last = closed.at(-1);
    const key = `${closed.length}|${last?.t}|${last?.c}`;
    const known = this.found.get(name);
    if (known?.key === key) return known.value as T;
    const value = find(closed);
    this.found.set(name, { key, value });
    return value;
  }
}
