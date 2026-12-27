import { DEFAULTS } from "@/config/defaults";
import { klinesWeight } from "@/lib/exchange/binance/klines";
import type { SymbolInfo } from "@/lib/exchange/binance/symbols";
import type { Logger } from "@/lib/log";
import type { Candle } from "@/lib/types";
import type { PumpCandleStore } from "./candle-store";
import type { PumpList, PumpRow, PumpUnlock } from "./events";
import { orderPumps, pumpRow, type RankedPump } from "./list";
import { DAY_MS, HOUR_MS } from "./series";

const CFG = DEFAULTS.pumps;
const BTC = "BTCUSDT";
/** Most candles in one answer of Binance. */
const PAGE = 1500;
/** While a first year is loading, the list is made anew after this many coins. */
const REBUILD_EVERY = 60;

/** Binance asked to wait: no other coin can be loaded before that. */
export class LoadPaused extends Error {
  constructor(readonly retryAfterSec: number) {
    super(`Binance REST is paused for ${retryAfterSec} s`);
  }
}

export interface PumpServiceOptions {
  store: () => Pick<PumpCandleStore, "write" | "read" | "lastTime" | "symbols" | "loadedFrom" | "setLoadedFrom" | "prune">;
  listed: () => Promise<readonly Pick<SymbolInfo, "symbol" | "onboardDate">[]>;
  /** Hourly candles from `startTime` on, at most `limit`; throws `LoadPaused` while Binance refuses every request. */
  loadHours: (symbol: string, startTime: number, limit: number) => Promise<Candle[]>;
  /** Exchange time, ms. */
  now: () => number;
  /** False with FIXTURES=1: nothing is loaded and the list stays empty. */
  enabled: boolean;
  /** The unlock to show beside a coin; none without a source of them. */
  unlockOf?: (symbol: string) => PumpUnlock | null;
  /** Called with the list after every round. */
  onRefreshed?: (rows: readonly PumpRow[]) => void;
  log: Logger;
  /** For tests. */
  wait?: (ms: number) => Promise<void>;
}

/**
 * «Пампы» (PRD §10.10): keeps a year of hourly candles of every coin and makes the list from them once an hour. What is stored is
 * shown first; then the missing last hours are loaded, then the years of coins seen for the first time, at a pace that leaves the
 * REST budget to the charts. A round that breaks off goes on from the same place a little later.
 */
export class PumpService {
  private list: PumpList = { ts: 0, rows: [], loaded: 0, total: 0, leftOut: 0 };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  /** Coins that failed in the last round: they go last in the next one and cannot end it, so they do not hold up the others. */
  private failing = new Set<string>();
  private stopped = false;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(private readonly options: PumpServiceOptions) {
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** The list as it was made, without the unlocks `get` looks up for every row. */
  listed(): Pick<PumpList, "rows"> {
    return this.list;
  }

  get(): PumpList {
    const { unlockOf } = this.options;
    return unlockOf ? { ...this.list, rows: this.list.rows.map((row) => ({ ...row, unlock: unlockOf(row.symbol) })) } : this.list;
  }

  /** Idempotent. */
  start(): void {
    if (!this.options.enabled || this.timer || this.running || this.stopped) return;
    this.plan(CFG.startDelaySec * 1000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private plan(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh().catch((error) => {
        this.options.log.warn("pumps: refresh failed", { error: String(error) });
        return CFG.retrySec;
      }).then((retrySec) => {
        const now = this.options.now();
        this.plan(retrySec !== null ? retrySec * 1000 : HOUR_MS - (now % HOUR_MS) + CFG.refreshAfterHourSec * 1000);
      });
    }, ms);
    this.timer.unref?.();
  }

  /** One round: the stored list, the new hours, the missing years. Returns after how many seconds to go on, null when it is done. */
  async refresh(): Promise<number | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const store = this.options.store();
      // before anything is asked for: without a network the stored list is still worth showing
      if (this.list.ts === 0) await this.rebuild(store.symbols().map((symbol) => ({ symbol })));
      const listed = await this.options.listed();
      const coins = [...listed].sort((a, b) => Number(b.symbol === BTC) - Number(a.symbol === BTC)
        || Number(this.failing.has(a.symbol)) - Number(this.failing.has(b.symbol)));
      const from = Math.floor((this.options.now() - CFG.keepDays * DAY_MS) / DAY_MS) * DAY_MS;
      const retrySec = await this.loadAll(coins, from);
      if (this.stopped) return null;
      await this.rebuild(coins);
      if (retrySec !== null) return retrySec;
      store.prune(from);
      if (this.list.rows.length > 0) this.options.onRefreshed?.(this.list.rows);
      return null;
    } finally {
      this.running = false;
    }
  }

  /** The new hours of every coin, then the years not loaded yet. Returns after how many seconds to go on when it had to break off. */
  private async loadAll(coins: readonly Pick<SymbolInfo, "symbol" | "onboardDate">[], from: number): Promise<number | null> {
    const store = this.options.store();
    const failedBefore = this.failing;
    const failed = (this.failing = new Set<string>());
    let inARow = 0;
    /** Null: go on with the next coin. */
    const attempt = async (symbol: string, load: () => Promise<void>): Promise<number | null> => {
      try {
        await load();
        inARow = 0;
        return null;
      } catch (error) {
        if (failed.size === 0) this.options.log.warn("pumps: candles not loaded", { symbol, error: String(error) });
        if (error instanceof LoadPaused) return Math.max(CFG.retrySec, error.retryAfterSec);
        failed.add(symbol);
        return !failedBefore.has(symbol) && ++inARow >= CFG.maxFailures ? CFG.retrySec : null;
      }
    };
    for (const { symbol } of coins) {
      if (this.stopped) return null;
      const begun = store.loadedFrom(symbol);
      if (begun === null) continue;
      const last = store.lastTime(symbol);
      const retry = await attempt(symbol, () => this.load(symbol, Math.max(from, last === null ? begun : last + HOUR_MS), Infinity));
      if (retry !== null) return retry;
    }
    let fresh = 0;
    for (const { symbol, onboardDate } of coins) {
      if (this.stopped) return null;
      const target = Math.max(from, Math.floor((onboardDate ?? 0) / HOUR_MS) * HOUR_MS);
      const have = store.loadedFrom(symbol);
      if (have !== null && have <= target) continue;
      const retry = await attempt(symbol, async () => {
        await this.load(symbol, target, have ?? Infinity);
        if (!this.stopped) store.setLoadedFrom(symbol, target);
      });
      if (retry !== null) return retry;
      if (++fresh % REBUILD_EVERY === 0) await this.rebuild(coins);
    }
    if (failed.size > 0) this.options.log.warn("pumps: some coins were not refreshed", { failed: failed.size });
    return null;
  }

  /** Loads the closed hours of [from, until) page by page. */
  private async load(symbol: string, from: number, until: number): Promise<void> {
    for (let at = from; !this.stopped;) {
      const end = Math.min(until, Math.floor(this.options.now() / HOUR_MS) * HOUR_MS);
      const hours = Math.min(PAGE, Math.ceil((end - at) / HOUR_MS));
      if (hours <= 0) return;
      const candles = await this.options.loadHours(symbol, at, hours);
      this.options.store().write(symbol, candles.filter((k) => k.closed && k.t < end));
      await this.wait((klinesWeight(hours) / CFG.weightPerMin) * 60_000);
      const last = candles.at(-1);
      if (!last || last.t < at) return;
      at = last.t + HOUR_MS;
    }
  }

  /** Makes the list from what is stored, a coin at a time so that the prices keep flowing. */
  private async rebuild(coins: readonly { symbol: string }[]): Promise<void> {
    const store = this.options.store();
    const loaded = coins.filter(({ symbol }) => store.loadedFrom(symbol) !== null);
    const lastTimes = new Map(loaded.map(({ symbol }) => [symbol, store.lastTime(symbol) ?? 0]));
    const btcLast = lastTimes.get(BTC) ?? 0;
    const newest = [...lastTimes.values()].filter((t) => t > btcLast - CFG.goneDays * DAY_MS).sort((a, b) => b - a);
    const last = Math.min(btcLast, newest[Math.floor((newest.length - 1) * CFG.listShare)] ?? 0);
    if (last === 0) {
      this.list = { ...this.list, loaded: loaded.length, total: coins.length };
      return;
    }
    const until = last + HOUR_MS;
    const from = Math.floor((until - CFG.keepDays * DAY_MS) / DAY_MS) * DAY_MS;
    const hours = (until - from) / HOUR_MS;
    const btc = store.read(BTC, from, hours);
    const ranked: RankedPump[] = [];
    for (const { symbol } of loaded) {
      if (this.stopped) return;
      // a coin without the newest hours is left out: its numbers would be of another time than the rest
      if (symbol === BTC || DEFAULTS.inPlay.exclude.includes(symbol) || lastTimes.get(symbol)! < last) continue;
      const row = pumpRow(symbol, store.read(symbol, from, hours), btc);
      if (row) ranked.push(row);
      await new Promise((resolve) => setImmediate(resolve));
    }
    this.list = { ts: until, rows: orderPumps(ranked), loaded: loaded.length, total: coins.length, leftOut: newest.filter((t) => t < last).length };
  }
}
