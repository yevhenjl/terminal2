import type Database from "better-sqlite3";
import { DEFAULTS } from "@/config/defaults";
import type { Logger } from "@/lib/log";
import { CoinGecko } from "./coingecko";
import type { PumpUnlock } from "./events";
import { DAY_MS } from "./series";
import type { DatedUnlock } from "./unlock-file";
import { nextUnlock, supplyJumps, upcoming, type SupplyJump } from "./unlocks";

const CFG = DEFAULTS.pumps.unlocks;

interface Known { coinId: string | null; jumps: SupplyJump[]; checkedTs: number }

export interface UnlockServiceOptions {
  db: () => Database.Database;
  /** Dates that are known: they go before the estimate. */
  dated: { of: (symbol: string) => readonly DatedUnlock[] };
  /** Null without `COINGECKO_API_KEY`: nothing is estimated. */
  source: Pick<CoinGecko, "idsByTicker" | "markets" | "dailySupply"> | null;
  now: () => number;
  log: Logger;
  /** For tests. */
  wait?: (ms: number) => Promise<void>;
}

/** 1000PEPEUSDT trades 1000 PEPE: the ticker of the coin and how many of them a contract's price is for. */
export function coinOf(symbol: string): { ticker: string; units: number } {
  const [, units, ticker] = /^(1000000|1000)?(.+)USDT$/u.exec(symbol) ?? [];
  return { ticker: (ticker ?? symbol).toUpperCase(), units: units ? Number(units) : 1 };
}

/**
 * When the coins of «Пампы» unlock (PRD §10.10): their supply is asked for once a week and the jumps in it are kept in
 * `pump_unlocks`. A coin is found on CoinGecko by its ticker and its price, because tickers repeat.
 */
export class UnlockService {
  private known: Map<string, Known> | null = null;
  private running = false;
  private stopped = false;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(private readonly options: UnlockServiceOptions) {
    this.wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  stop(): void {
    this.stopped = true;
  }

  unlockOf(symbol: string): PumpUnlock | null {
    const now = this.options.now();
    for (const { day, sharePct } of this.options.dated.of(symbol)) {
      const known = upcoming(day, now, { sharePct, estimated: false });
      if (known) return known;
    }
    const jumps = this.options.source ? this.all().get(symbol)?.jumps : undefined;
    return jumps ? nextUnlock(jumps, now) : null;
  }

  /** Asks for the coins whose turn it is. The first failure ends the round: the rest waits for the next one, an hour later. */
  async refresh(coins: readonly { symbol: string; price: number }[]): Promise<void> {
    const { source, log } = this.options;
    if (!source || this.running || this.stopped) return;
    this.running = true;
    try {
      const due = coins.filter(({ symbol }) => this.options.now() - (this.all().get(symbol)?.checkedTs ?? 0) >= CFG.checkDays * DAY_MS);
      if (due.length === 0) return;
      const ids = await this.identify(due.filter(({ symbol }) => !this.all().get(symbol)?.coinId), source);
      for (const { symbol } of due) {
        if (this.stopped) return;
        const coinId = this.all().get(symbol)?.coinId ?? ids.get(symbol) ?? null;
        if (coinId === null) {
          this.save(symbol, { coinId, jumps: [], checkedTs: this.options.now() });
          continue;
        }
        const { firstDay, supply } = await source.dailySupply(coinId);
        this.save(symbol, { coinId, jumps: supplyJumps(supply, firstDay), checkedTs: this.options.now() });
        await this.wait(CFG.pauseMs);
      }
    } catch (error) {
      log.warn("pumps: unlocks not loaded", { error: String(error) });
    } finally {
      this.running = false;
    }
  }

  /** The CoinGecko id of each coin: among those with its ticker and about its price, the most traded one. */
  private async identify(coins: readonly { symbol: string; price: number }[], source: NonNullable<UnlockServiceOptions["source"]>): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (coins.length === 0) return out;
    const byTicker = await source.idsByTicker();
    const ids = [...new Set(coins.flatMap(({ symbol }) => byTicker.get(coinOf(symbol).ticker) ?? []))];
    const markets = new Map<string, { price: number; volume: number }>();
    for (let i = 0; i < ids.length && !this.stopped; i += CoinGecko.perPage) {
      await this.wait(CFG.pauseMs);
      for (const m of await source.markets(ids.slice(i, i + CoinGecko.perPage))) markets.set(m.id, m);
    }
    for (const { symbol, price } of coins) {
      const { ticker, units } = coinOf(symbol);
      const best = (byTicker.get(ticker) ?? []).flatMap((id) => {
        const m = markets.get(id);
        return m && Math.abs((m.price * units) / price - 1) < CFG.priceMatch ? [{ id, volume: m.volume }] : [];
      }).sort((a, b) => b.volume - a.volume)[0];
      if (best) out.set(symbol, best.id);
    }
    return out;
  }

  private all(): Map<string, Known> {
    if (!this.known) {
      const rows = this.options.db().prepare("SELECT symbol, coin_id, jumps, checked_ts FROM pump_unlocks").all() as
        { symbol: string; coin_id: string | null; jumps: string; checked_ts: number }[];
      this.known = new Map(rows.map((r) => [r.symbol, { coinId: r.coin_id, jumps: JSON.parse(r.jumps) as SupplyJump[], checkedTs: r.checked_ts }]));
    }
    return this.known;
  }

  private save(symbol: string, known: Known): void {
    this.options.db().prepare(
      `INSERT INTO pump_unlocks (symbol, coin_id, jumps, checked_ts) VALUES (?, ?, ?, ?)
       ON CONFLICT (symbol) DO UPDATE SET coin_id = excluded.coin_id, jumps = excluded.jumps, checked_ts = excluded.checked_ts`,
    ).run(symbol, known.coinId, JSON.stringify(known.jumps), known.checkedTs);
    this.all().set(symbol, known);
  }
}
