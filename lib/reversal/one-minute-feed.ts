import { DEFAULTS } from "@/config/defaults";
import { klineStreamName, parseKlineEvent } from "@/lib/exchange/binance/kline-stream";
import { aggTradeStreamName, parseMarketEvent } from "@/lib/exchange/binance/market-stream";
import { consoleLogger, type Logger } from "@/lib/log";
import { CandleSeries } from "@/lib/screener/candle-series";
import type { Candle } from "@/lib/types";
import { BINANCE_PROTOCOL, type WsManager, type WsProtocol } from "@/lib/ws/ws-manager";
import type { OneMinuteState } from "./events";

const CFG = DEFAULTS.reversal.onDemand;
const MIN_MS = 60_000;
// back to 00:00 UTC for the session VWAP: the same candles the chart's VWAP is made of (PRD §5)
const BARS = DEFAULTS.vwap.oneMinuteBars;
const REPAIR_LIMIT = DEFAULTS.ws.resyncCandles + 1;

export type OnDemandRoute = "onDemand";

/** The trades of up to 20 coins on a `/market` connection of their own: on the shared one every listener would read them. */
export const ON_DEMAND_PROTOCOL: WsProtocol = {
  ...BINANCE_PROTOCOL,
  url: (baseUrl) => `${baseUrl.replace(/\/$/, "")}/market/ws`,
};

export interface OneMinuteFeedOptions {
  ws: Pick<WsManager<OnDemandRoute>, "subscribe">;
  /** `klines?interval=1m` through the shared REST limiter. */
  loadKlines: (symbol: string, tf: "1m", limit: number) => Promise<Candle[]>;
  /** Every trade of a followed symbol, as it comes. */
  onPrice: (symbol: string, price: number) => void;
  log?: Logger;
}

interface Followed {
  series: CandleSeries;
  loading: boolean;
  failures: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
}

/** 1m candles and trades of the symbols that wait for a Trigger or have a live plan (PRD §10.7), subscribed on demand. */
export class OneMinuteFeed {
  private readonly followed = new Map<string, Followed>();
  private unsubscribe: (() => void) | null = null;
  private readonly log: Logger;

  constructor(private readonly opts: OneMinuteFeedOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  /** The symbols to follow from now on; the others are let go. */
  follow(symbols: ReadonlySet<string>): void {
    const added = [...symbols].filter((s) => !this.followed.has(s));
    const gone = [...this.followed.keys()].filter((s) => !symbols.has(s));
    if (added.length === 0 && gone.length === 0) return;
    for (const symbol of gone) {
      const { retryTimer } = this.followed.get(symbol)!;
      if (retryTimer) clearTimeout(retryTimer);
      this.followed.delete(symbol);
    }
    for (const symbol of added) {
      this.followed.set(symbol, { series: new CandleSeries(MIN_MS, BARS), loading: false, failures: 0, retryTimer: null });
      void this.load(symbol);
    }
    // the new set first, so the connection and the streams in both sets stay
    const before = this.unsubscribe;
    const streams = [...this.followed.keys()].flatMap((s) => [klineStreamName(s, "1m"), aggTradeStreamName(s)]);
    this.unsubscribe = streams.length > 0 ? this.opts.ws.subscribe("onDemand", streams, (m) => this.onMessage(m)) : null;
    before?.();
  }

  /** Once a second: a symbol whose candles stopped coming (a dead stream, a refused subscription) asks REST for them. */
  refresh(nowMs: number): void {
    for (const [symbol, { series }] of this.followed) {
      if (series.need() !== "none") continue;
      const newest = series.forming() ?? series.closed().at(-1);
      if (newest && nowMs - (newest.t + MIN_MS) <= CFG.staleSec * 1000) continue;
      series.expire();
      void this.load(symbol);
    }
  }

  stop(): void {
    this.follow(new Set());
  }

  symbols(): string[] {
    return [...this.followed.keys()];
  }

  state(symbol: string): OneMinuteState {
    const f = this.followed.get(symbol);
    if (!f || f.failures > 0) return "none";
    return f.series.need() === "none" ? "ok" : "loading";
  }

  /** Null until the history is in, and while a gap is being filled. */
  candles(symbol: string): { closed: readonly Candle[]; forming: Candle | null } | null {
    const series = this.followed.get(symbol)?.series;
    return series && series.need() === "none" ? { closed: series.closed(), forming: series.forming() } : null;
  }

  private async load(symbol: string): Promise<void> {
    const f = this.followed.get(symbol);
    if (!f || f.loading || f.retryTimer) return;
    f.loading = true;
    try {
      if (f.series.need() === "repair") f.series.repair(await this.opts.loadKlines(symbol, "1m", REPAIR_LIMIT));
      if (f.series.need() === "full") f.series.seed(await this.opts.loadKlines(symbol, "1m", BARS));
      f.failures = 0;
    } catch (error) {
      f.failures++;
      const waitSec = Math.min(CFG.retrySec * 2 ** (f.failures - 1), CFG.retryMaxSec);
      this.log.info("reversal: 1m candles not loaded", { symbol, retryInSec: waitSec, error: String(error) });
      if (this.followed.get(symbol) !== f) return;
      f.retryTimer = setTimeout(() => {
        f.retryTimer = null;
        void this.load(symbol);
      }, waitSec * 1000);
    } finally {
      f.loading = false;
    }
  }

  private onMessage(message: unknown): void {
    const kline = parseKlineEvent(message);
    if (kline) {
      const f = kline.tf === "1m" ? this.followed.get(kline.symbol) : undefined;
      if (f && !f.series.apply(kline.candle)) void this.load(kline.symbol);
      return;
    }
    const event = parseMarketEvent(message);
    if (event?.kind === "aggTrade" && this.followed.has(event.symbol)) this.opts.onPrice(event.symbol, event.price);
  }
}

/** Who gets the streams (PRD §10.7): Focus first, then by E; see `reversal.onDemand.keepSlotE`. */
export function pickStreams(wanted: readonly { symbol: string; focus: boolean; e: number }[], has: ReadonlySet<string>, cap: number): Set<string> {
  const rank = (w: (typeof wanted)[number]) => w.e + (has.has(w.symbol) ? CFG.keepSlotE : 0);
  return new Set([...wanted]
    .sort((x, y) => Number(y.focus) - Number(x.focus) || rank(y) - rank(x) || x.symbol.localeCompare(y.symbol))
    .slice(0, cap).map((w) => w.symbol));
}
