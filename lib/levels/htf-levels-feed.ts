import { DEFAULTS } from "@/config/defaults";
import { CandleFeed, type StreamClient } from "@/lib/chart/candle-feed";
import { tfMs } from "@/lib/chart/countdown";
import { roundToTick } from "@/lib/fib/levels";
import { consoleLogger, type Logger } from "@/lib/log";
import type { Candle, HtfTF, TF } from "@/lib/types";
import {
  approximatePoc, HTF_MS, levelLines, periodLevels, periodStart, pocSourceTf, type PeriodLevel, type PeriodLevels,
} from "./period";
import { buildZones, selectZones, type ShownZone, type ZonesModel } from "./zones";

// The POC waits this long past the period open: the closing kline of the previous period and its last lower-TF candle
// have arrived by then, so its ATR and volumes are final (it is cached for the whole period)
const POC_DELAY_MS = 5000;

export interface HtfLevelsModel {
  symbol: string;
  htf: HtfTF;
  levels: PeriodLevels;
  lines: PeriodLevel[];
  /** Layer 2: the HTF Zones to draw (up to 3 a side near the price, S ≥ 3); empty while the price is unknown. */
  zones: ShownZone[];
}

/** Candles of the higher timeframe and the POCs found so far, kept per symbol and timeframe for an instant switch back. */
export class HtfCache {
  private readonly candles = new Map<string, Candle[]>();
  private readonly pocs = new Map<string, number | null>();
  private static readonly MAX = 24;

  getCandles(symbol: string, htf: HtfTF): Candle[] | undefined {
    return this.candles.get(`${symbol}|${htf}`);
  }

  putCandles(symbol: string, htf: HtfTF, candles: Candle[]): void {
    const key = `${symbol}|${htf}`;
    this.candles.delete(key);
    this.candles.set(key, candles);
    for (const k of this.candles.keys()) if (this.candles.size > HtfCache.MAX) this.candles.delete(k);
  }

  /** undefined: not looked up yet; null: the period has no lower-TF candles with volume. */
  getPoc(key: string): number | null | undefined {
    return this.pocs.get(key);
  }

  putPoc(key: string, poc: number | null): void {
    this.pocs.set(key, poc);
    for (const k of this.pocs.keys()) if (this.pocs.size > HtfCache.MAX * 4) this.pocs.delete(k);
  }
}

export interface HtfLevelsFeedOptions {
  symbol: string;
  htf: HtfTF;
  stream: StreamClient;
  cache: HtfCache;
  fetchKlines: (tf: TF | HtfTF, limit: number, endTime?: number) => Promise<Candle[]>;
  /** Exchange time in ms. */
  now: () => number;
  /** tickSize of the symbol, or null while unknown (the POC is then shown unrounded). */
  tickSize: () => string | null;
  /** The last price, for picking the zones near it; null while unknown. */
  price?: () => number | null;
  /** The chart's Fib 1.414–1.618 zone while the grid is shown (a confluence for the Zone Strength), else null. */
  fibZone?: () => readonly [number, number] | null;
  /** Called with the levels whenever they may have changed; null while they are unknown. */
  onChange: (model: HtfLevelsModel | null) => void;
  log?: Logger;
}

/**
 * Data of Layer 1 (PRD §5 «Данные»): REST candles of the higher timeframe plus its live `<symbol>@kline_<htf>` stream on
 * the shared `/market` socket, and the lower-TF candles of the previous period for its POC, fetched once per period.
 */
export class HtfLevelsFeed {
  private readonly feed: CandleFeed;
  private candles: Candle[] | null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pocLoading: string | null = null;
  private pocFailures = 0;
  private pocRetryAt = 0;
  private stopped = false;
  // REST answered for this feed: until then the cache may draw, but no POC is computed from it
  private fresh = false;
  // the zones change only when a higher-timeframe candle closes: built once per newest closed candle
  private zones: { key: string; model: ZonesModel | null } | null = null;
  private readonly log: Logger;

  constructor(private readonly opts: HtfLevelsFeedOptions) {
    const { symbol, htf, stream } = opts;
    this.log = opts.log ?? consoleLogger;
    // cached candles draw at once only while their newest one is still the current period: older ones would show a
    // partial candle as the previous period until REST answers
    const cached = opts.cache.getCandles(symbol, htf);
    const last = cached?.at(-1);
    this.candles = cached && last && last.t >= periodStart(htf, opts.now()) ? cached : null;
    const store = (candles: Candle[]) => {
      this.fresh = true;
      this.candles = candles;
      opts.cache.putCandles(symbol, htf, candles);
      this.emit();
    };
    this.feed = new CandleFeed({
      symbol, tf: htf, stream, historyLimit: DEFAULTS.levels.historyBars[htf],
      fetchHistory: (limit, endTime) => opts.fetchKlines(htf, limit, endTime),
      onSnapshot: store,
      onRepair: store,
      onOlder: () => {},
      onUpdate: () => {
        const candles = this.feed.candles();
        if (candles) store(candles);
      },
      onStatus: () => {},
      log: this.log,
    });
  }

  start(): void {
    this.feed.start();
    // the cached series draws at once; the timer catches a period boundary the stream has not reported yet
    this.emit();
    this.timer = setInterval(() => this.emit(), 1000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.feed.stop();
  }

  /** Recomputes the levels (cheap: one pass over ≤ 500 candles) and asks for the POC of a new period. */
  emit(): void {
    if (this.stopped) return;
    const { symbol, htf } = this.opts;
    const levels = this.candles ? periodLevels(this.candles, htf, this.opts.now(), DEFAULTS.levels.atrPeriod) : null;
    if (!levels) {
      this.opts.onChange(null);
      return;
    }
    const pocKey = `${symbol}|${htf}|${levels.prevT}`;
    let poc = this.opts.cache.getPoc(pocKey);
    if (poc === undefined && this.fresh && this.opts.now() >= levels.curT + POC_DELAY_MS) this.loadPoc(pocKey, levels);
    const tick = this.opts.tickSize();
    poc ??= null;
    if (poc !== null && tick) poc = roundToTick(poc, tick);
    const lines = levelLines(levels, poc, DEFAULTS.levels.showPc);
    this.opts.onChange({ symbol, htf, levels, lines, zones: this.shownZones(lines) });
  }

  /** Layer 2 (PRD §5 «Слой 2»): zones from the closed HTF candles, scored with the period levels, naked POC and Fib zone. */
  private shownZones(lines: readonly PeriodLevel[]): ShownZone[] {
    const candles = this.candles;
    const price = this.opts.price?.() ?? null;
    if (!candles || candles.length === 0 || price === null) return [];
    const closed = candles.at(-1)!.closed ? candles : candles.slice(0, -1);
    const key = `${closed.length}|${closed.at(-1)?.t}|${closed.at(-1)?.c}`;
    if (this.zones?.key !== key) this.zones = { key, model: buildZones(closed, this.opts.htf, DEFAULTS.levels.atrPeriod) };
    const model = this.zones.model;
    if (!model) return [];
    const poc = lines.find((l) => l.kind === "POC");
    const tick = this.opts.tickSize();
    return selectZones(model, price, {
      periodLevels: lines.filter((l) => l.kind !== "POC").map((l) => l.price),
      nakedPoc: poc && !poc.touched ? poc.price : null,
      fibZone: this.opts.fibZone?.() ?? null,
    }).map((z) => (tick ? { ...z, lo: roundToTick(z.lo, tick), hi: roundToTick(z.hi, tick) } : z));
  }

  private loadPoc(key: string, levels: PeriodLevels): void {
    if (this.pocLoading === key || Date.now() < this.pocRetryAt) return;
    this.pocLoading = key;
    const { htf } = this.opts;
    const lower = pocSourceTf(htf);
    const limit = Math.ceil(HTF_MS[htf] / tfMs(lower));
    const binWidth = levels.atr === null ? 0 : levels.atr * DEFAULTS.levels.pocBinAtr;
    this.opts.fetchKlines(lower, limit, levels.curT - 1)
      .then((candles) => {
        if (this.stopped) return;
        this.pocFailures = 0;
        this.opts.cache.putPoc(key, approximatePoc(candles, levels.prevT, levels.curT, binWidth));
        this.emit();
      })
      .catch((error: unknown) => {
        if (this.stopped) return;
        this.log.warn("levels: POC candles request failed", { symbol: this.opts.symbol, error: String(error) });
        this.pocRetryAt = Date.now() + Math.min(60_000, 2000 * 2 ** this.pocFailures++);
      })
      .finally(() => {
        if (this.pocLoading === key) this.pocLoading = null;
      });
  }
}
