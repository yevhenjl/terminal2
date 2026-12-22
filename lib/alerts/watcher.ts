import { randomUUID } from "node:crypto";
import { DEFAULTS } from "@/config/defaults";
import { tfMs } from "@/lib/chart/countdown";
import { klineStreamName, parseKlineEvent } from "@/lib/exchange/binance/kline-stream";
import type { MiniTicker } from "@/lib/exchange/binance/tickers";
import { consoleLogger, type Logger } from "@/lib/log";
import type { Candle, PriceAlert, Side, TF } from "@/lib/types";
import type { WsManager } from "@/lib/ws/ws-manager";
import { cross, fire, mayFire, NO_SIDE, wants } from "./crossing";
import type { AlertChange, AlertFiring, FiringReport, NewAlert } from "./events";
import type { AlertStore, StoredAlert } from "./store";

const CFG = DEFAULTS.alerts;

export interface AlertWatcherOptions {
  ws: Pick<WsManager, "subscribe" | "onReconnected">;
  /** Opened at the first use. */
  store: () => AlertStore;
  /** The newest candles of a symbol, the last closed one among them. */
  loadCandles: (symbol: string, tf: TF) => Promise<Candle[]>;
  /** Exchange time, ms. */
  now: () => number;
  log?: Logger;
}

/** One symbol of a `!miniTicker@arr` frame. `ts`: its event time, ms. */
export type PriceTick = Pick<MiniTicker, "symbol" | "last" | "ts">;

export interface AlertListener {
  /** The set of active alerts, or one of them, changed other than by firing. */
  onChanged: () => void;
  onFired: (firing: AlertFiring) => void;
}

/** A request the watcher refuses; `status` is the HTTP answer. */
export class AlertError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) {
    super(message);
  }
}

/** `since`: when its level was set, exchange time; what the price was before that says nothing about it. */
interface Watched extends StoredAlert { since: number }

type ClosedCandle = Pick<Candle, "t" | "c">;

/**
 * The server's side of the Price Alerts (PRD §13.4), so they work with the tab closed: tick alerts are checked on every
 * `!miniTicker@arr` frame (once a second), close alerts on their own `<symbol>@kline_<tf>` streams. The screener's candles
 * would do for 5m and 15m of the Universe only, and an alert may be about any symbol and timeframe.
 */
export class AlertWatcher {
  private readonly active = new Map<string, Watched>();
  /** The last price of every symbol, and the moment it is from. */
  private readonly prices = new Map<string, { last: number; at: number }>();
  /** Firings the table did not take, by alert id; written again until it does. */
  private readonly unsaved = new Map<string, { firing: AlertFiring; watched: Watched }>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** The last closed candle by `SYMBOL|tf`, for the timeframes that close alerts wait for. */
  private readonly closes = new Map<string, ClosedCandle | null>();
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
  private listener: AlertListener | null = null;
  private loaded = false;
  private started = false;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  private offReconnected: (() => void) | null = null;
  private readonly log: Logger;

  constructor(private readonly opts: AlertWatcherOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  listen(listener: AlertListener): void {
    this.listener = listener;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.offReconnected = this.opts.ws.onReconnected((route) => {
      // a close may have been missed while the connection was down
      if (route === "market") for (const key of this.closes.keys()) void this.loadClose(key);
    });
    this.tryLoad();
  }

  stop(): void {
    this.started = false;
    if (this.loadTimer) clearTimeout(this.loadTimer);
    this.loadTimer = null;
    this.saveUnsaved();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.offReconnected?.();
    this.offReconnected = null;
    this.watchCloses();
  }

  /** The active alerts, oldest first. */
  list(): PriceAlert[] {
    this.load();
    return [...this.active.values()].map((w) => w.alert);
  }

  /** The active ones and those that are over. */
  all(): PriceAlert[] {
    return this.opts.store().all();
  }

  /** What fired lately, oldest first: a page that was closed at the time shows it when it opens. */
  recentFirings(): AlertFiring[] {
    return this.opts.store().firings(this.opts.now() - CFG.missedHours * 3_600_000);
  }

  create({ seen, ...input }: NewAlert): PriceAlert {
    this.load();
    if (this.active.size >= CFG.maxActive) throw new AlertError(409, `не больше ${CFG.maxActive} активных алертов`);
    const now = Math.round(this.opts.now());
    const alert = withTf({ ...input, id: randomUUID(), createdTs: now, active: true });
    this.opts.store().prune(now);
    this.put(alert, { seen });
    return alert;
  }

  /** `seen`: the price the page shows, see `events.ts`. */
  change(id: string, change: AlertChange, seen?: number): PriceAlert {
    const known = this.find(id);
    const alert = withTf({ ...known.alert, ...change });
    if (alert.trigger === "close" && alert.tf === undefined) throw new AlertError(400, "tf is required for trigger «close»");
    if (alert.active && !known.alert.active && this.active.size >= CFG.maxActive) throw new AlertError(409, `не больше ${CFG.maxActive} активных алертов`);
    const sameLevel = known.alert.active && alert.price === known.alert.price && alert.trigger === known.alert.trigger && alert.tf === known.alert.tf;
    this.put(alert, { seen, keep: sameLevel ? known : undefined });
    return alert;
  }

  remove(id: string): void {
    this.load();
    if (!this.opts.store().remove(id)) throw new AlertError(404, "no such alert");
    this.active.delete(id);
    this.unsaved.delete(id);
    this.watchCloses();
    this.listener?.onChanged();
  }

  /** A page saw the crossing in the trades before the next frame came; one that has already fired, or was moved meanwhile, stays as it is. */
  report(id: string, { after, level, side, price }: FiringReport): PriceAlert {
    const known = this.find(id);
    const { alert } = known;
    const same = alert.active && alert.trigger === "tick" && alert.price === level && (alert.firedTs ?? 0) === after;
    if (same && wants(alert, side) && mayFire(alert, this.opts.now())) this.fire(known, side, price);
    return known.alert;
  }

  /** One `!miniTicker@arr` frame. */
  onPrices(ticks: readonly PriceTick[]): void {
    const now = this.opts.now();
    const came = new Map(ticks.map(({ symbol, last, ts }) => [symbol, { last, at: priceTime(ts, now) }]));
    for (const [symbol, price] of came) this.prices.set(symbol, price);
    for (const watched of [...this.active.values()]) {
      const price = came.get(watched.alert.symbol);
      if (watched.alert.trigger === "tick" && price !== undefined && !this.isBefore(price.at, watched)) this.step(watched, price.last);
    }
  }

  /** Whether a price of the moment `at` is from before the alert's level was set. */
  private isBefore(at: number, watched: Watched): boolean {
    // our clock ran ahead at that moment and was put right since: the alert must not stay silent until then
    watched.since = Math.min(watched.since, this.opts.now());
    return at < watched.since;
  }

  private find(id: string): Watched {
    this.load();
    const known = this.active.get(id) ?? this.unsaved.get(id)?.watched;
    if (known) return known;
    const stored = this.opts.store().get(id);
    if (!stored) throw new AlertError(404, "no such alert");
    return watch(stored);
  }

  private load(): void {
    if (this.loaded) return;
    for (const stored of this.opts.store().active()) this.active.set(stored.alert.id, watch(stored));
    this.loaded = true;
    this.watchCloses();
  }

  private tryLoad(): void {
    try {
      this.load();
      this.watchCloses(); // loaded by a request before the start
    } catch (error) {
      this.log.warn("alerts: table unreadable, retrying", { error: String(error) });
      this.loadTimer = setTimeout(() => this.tryLoad(), CFG.retrySec * 1000);
    }
  }

  /** Stores the alert and watches it; `keep`: its level is the same, so is the side the price was on. */
  private put(alert: PriceAlert, { seen, keep }: { seen?: number; keep?: Watched }): void {
    const watched: Watched = { alert, cross: keep?.cross ?? NO_SIDE, since: keep?.since ?? this.opts.now() };
    if (!keep) {
      const price = alert.trigger === "tick" ? (seen ?? this.freshPrice(alert.symbol)) : this.closes.get(closeKey(alert))?.c;
      if (price !== undefined) watched.cross = cross(NO_SIDE, alert.price, price).state;
    }
    this.opts.store().save(watched);
    this.unsaved.delete(alert.id);
    if (alert.active) this.active.set(alert.id, watched);
    else this.active.delete(alert.id);
    this.watchCloses();
    this.listener?.onChanged();
  }

  /** An old price could be on the other side of the level by now, and the next one would look like a crossing. */
  private freshPrice(symbol: string): number | undefined {
    const known = this.prices.get(symbol);
    return known && this.opts.now() - known.at <= CFG.priceFreshSec * 1000 ? known.last : undefined;
  }

  private step(watched: Watched, price: number, candleTime?: number): void {
    const { state, crossed } = cross(watched.cross, watched.alert.price, price);
    if (state === watched.cross) return;
    watched.cross = state;
    if (crossed && wants(watched.alert, crossed) && mayFire(watched.alert, this.opts.now())) {
      this.fire(watched, crossed, price, candleTime);
      return;
    }
    this.write(() => this.opts.store().save(watched));
  }

  private fire(watched: Watched, side: Side, price: number, candleTime?: number): void {
    const firing = fire(watched.alert, this.opts.now(), side, price, candleTime);
    watched.alert = firing.alert;
    if (!firing.alert.active) {
      this.active.delete(firing.alert.id);
      this.watchCloses();
    }
    // the trader hears of it even when the database does not
    this.unsaved.set(firing.alert.id, { firing, watched });
    this.saveUnsaved();
    this.listener?.onFired(firing);
  }

  private saveUnsaved(): void {
    for (const [id, { firing, watched }] of [...this.unsaved]) {
      if (this.write(() => this.opts.store().saveFiring(firing, watched.cross))) this.unsaved.delete(id);
    }
    if (this.unsaved.size === 0 || this.saveTimer || !this.started) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveUnsaved();
    }, CFG.retrySec * 1000);
  }

  private write(run: () => void): boolean {
    try {
      run();
      return true;
    } catch (error) {
      this.log.warn("alerts: write failed", { error: String(error) });
      return false;
    }
  }

  /** Follows the candles of the timeframes that active close alerts wait for, and only those. */
  private watchCloses(): void {
    const wanted = new Set(this.started ? [...this.active.values()].filter((w) => w.alert.trigger === "close").map((w) => closeKey(w.alert)) : []);
    const added = [...wanted].filter((key) => !this.closes.has(key));
    const gone = [...this.closes.keys()].filter((key) => !wanted.has(key));
    if (added.length + gone.length === 0) return;
    for (const key of gone) {
      this.closes.delete(key);
      clearTimeout(this.retries.get(key));
      this.retries.delete(key);
    }
    for (const key of added) this.closes.set(key, null);
    const previous = this.unsubscribe;
    this.unsubscribe = wanted.size === 0 ? null
      : this.opts.ws.subscribe("market", [...wanted].map((key) => klineStreamName(...splitKey(key))), (message) => this.onKline(message));
    previous?.();
    for (const key of added) void this.loadClose(key);
  }

  private onKline(message: unknown): void {
    const update = parseKlineEvent(message);
    if (update?.candle.closed) this.onClose(`${update.symbol}|${update.tf}`, update.candle);
  }

  /**
   * The last closed candle over REST: it tells a new alert which side the price closed on last, and catches the close that
   * came while the server or its connection was down.
   */
  private async loadClose(key: string, retrySec: number = CFG.retrySec): Promise<void> {
    clearTimeout(this.retries.get(key));
    this.retries.delete(key);
    try {
      const last = (await this.opts.loadCandles(...splitKey(key))).findLast((c) => c.closed);
      if (last) this.onClose(key, last);
    } catch (error) {
      if (!this.closes.has(key) || this.retries.has(key)) return;
      this.log.info("alerts: last closed candle not loaded, retrying", { key, error: String(error) });
      this.retries.set(key, setTimeout(() => void this.loadClose(key, Math.min(retrySec * 2, CFG.retryMaxSec)), retrySec * 1000));
    }
  }

  private onClose(key: string, { t, c }: ClosedCandle): void {
    const known = this.closes.get(key);
    if (known === undefined || (known !== null && known.t >= t)) return; // not waited for, or seen already
    this.closes.set(key, { t, c });
    const closedAt = t + tfMs(splitKey(key)[1]);
    for (const watched of [...this.active.values()]) {
      if (watched.alert.trigger !== "close" || closeKey(watched.alert) !== key) continue;
      // a close from before the level was set tells the side only: the price did not cross the level, it was put there
      if (this.isBefore(closedAt, watched)) watched.cross = NO_SIDE;
      this.step(watched, c, t);
    }
  }
}

/**
 * The moment a price is from, by the exchange's clock. Clocks that clearly disagree say nothing about its age, and then it
 * is the moment it came.
 */
const priceTime = (ts: number, now: number): number => (ts < now && now - ts <= CFG.priceLateMaxSec * 1000 ? ts : now);

/** One read from the table. A move is not stored there, only the creation. */
const watch = (stored: StoredAlert): Watched => ({ ...stored, since: stored.alert.createdTs });

const closeKey = ({ symbol, tf }: Pick<PriceAlert, "symbol" | "tf">): string => `${symbol}|${tf}`;
const splitKey = (key: string): [string, TF] => key.split("|") as [string, TF];

/** A tick alert has no timeframe. */
function withTf({ tf, ...alert }: PriceAlert): PriceAlert {
  return alert.trigger === "close" && tf !== undefined ? { ...alert, tf } : alert;
}
