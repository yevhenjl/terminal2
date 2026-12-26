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

export interface PumpServiceOptions {
  store: () => Pick<PumpCandleStore, "write" | "read" | "lastTime" | "loadedFrom" | "setLoadedFrom" | "prune">;
  listed: () => Promise<readonly Pick<SymbolInfo, "symbol" | "onboardDate">[]>;
  /** Hourly candles from `startTime` on, at most `limit`. */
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
 * REST budget to the charts.
 */
export class PumpService {
  private list: PumpList = { ts: 0, rows: [], loaded: 0, total: 0 };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private stopped = false;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(private readonly options: PumpServiceOptions) {
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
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
      void this.refresh().catch((error) => this.options.log.warn("pumps: refresh failed", { error: String(error) })).finally(() => {
        const now = this.options.now();
        this.plan(HOUR_MS - (now % HOUR_MS) + CFG.refreshAfterHourSec * 1000);
      });
    }, ms);
    this.timer.unref?.();
  }

  /** One round: the stored list, the new hours, the missing years. */
  async refresh(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const store = this.options.store();
      const listed = await this.options.listed();
      const coins = [...listed].sort((a, b) => Number(b.symbol === BTC) - Number(a.symbol === BTC));
      if (this.list.ts === 0) await this.rebuild(coins);
      const from = Math.floor((this.options.now() - CFG.keepDays * DAY_MS) / DAY_MS) * DAY_MS;
      let failed = 0;
      const attempt = async (symbol: string, load: () => Promise<void>) => {
        try {
          await load();
        } catch (error) {
          if (failed++ === 0) this.options.log.warn("pumps: candles not loaded", { symbol, error: String(error) });
        }
      };
      for (const { symbol } of coins) {
        if (this.stopped) return;
        const begun = store.loadedFrom(symbol);
        if (begun === null) continue;
        const last = store.lastTime(symbol);
        await attempt(symbol, () => this.load(symbol, Math.max(from, last === null ? begun : last + HOUR_MS), Infinity));
      }
      await this.rebuild(coins);
      let fresh = 0;
      for (const { symbol, onboardDate } of coins) {
        if (this.stopped) return;
        const target = Math.max(from, Math.floor((onboardDate ?? 0) / HOUR_MS) * HOUR_MS);
        const have = store.loadedFrom(symbol);
        if (have !== null && have <= target) continue;
        await attempt(symbol, async () => {
          await this.load(symbol, target, have ?? Infinity);
          store.setLoadedFrom(symbol, target);
        });
        if (++fresh % REBUILD_EVERY === 0) await this.rebuild(coins);
      }
      if (fresh > 0) await this.rebuild(coins);
      store.prune(from);
      if (failed > 0) this.options.log.warn("pumps: some coins were not refreshed", { failed });
      if (this.list.rows.length > 0) this.options.onRefreshed?.(this.list.rows);
    } finally {
      this.running = false;
    }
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
    const last = store.lastTime(BTC);
    if (last === null) {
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
      if (symbol === BTC || DEFAULTS.inPlay.exclude.includes(symbol)) continue;
      const row = pumpRow(symbol, store.read(symbol, from, hours), btc);
      if (row) ranked.push(row);
      await new Promise((resolve) => setImmediate(resolve));
    }
    this.list = { ts: until, rows: orderPumps(ranked), loaded: loaded.length, total: coins.length };
  }
}
