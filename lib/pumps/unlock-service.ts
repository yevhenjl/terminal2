import type Database from "better-sqlite3";
import { DEFAULTS } from "@/config/defaults";
import type { Logger } from "@/lib/log";
import { ZodError } from "zod";
import { CoinGecko, CoinGeckoError } from "./coingecko";
import type { PumpUnlock } from "./events";
import { DAY_MS } from "./series";
import type { DatedUnlock } from "./unlock-file";
import { nextUnlock, supplyJumps, upcoming, type SupplyJump } from "./unlocks";

const CFG = DEFAULTS.pumps.unlocks;
/** Failures in a row after which a round ends; a refused key or a limit ends it at once. */
const MAX_FAILURES = 3;
const REFUSED = [401, 403, 429];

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
  const [, units, ticker] = /^(1000000|1000|1M)?(.+)USDT$/u.exec(symbol) ?? [];
  return { ticker: (ticker ?? symbol).toUpperCase(), units: units === "1M" ? 1_000_000 : Number(units ?? 1) };
}

/**
 * When the coins of «Пампы» unlock (PRD §10.10): their supply is asked for once a week and the jumps in it are kept in
 * `pump_unlocks`. A coin is found on CoinGecko by its ticker and its price, because tickers repeat.
 */
export class UnlockService {
  private known: Map<string, Known> | null = null;
  private running = false;
  /** Coins that failed in the last round: they go last in the next one and cannot end it. */
  private failing = new Set<string>();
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
    const dated = this.options.dated.of(symbol);
    for (const { day, sharePct } of dated) {
      const known = upcoming(day, now, { sharePct, estimated: false });
      if (known) return known;
    }
    const jumps = this.options.source ? this.all().get(symbol)?.jumps : undefined;
    const estimate = jumps ? nextUnlock(jumps, now) : null;
    return estimate && dated.some(({ day }) => Math.abs(estimate.ts / DAY_MS - day) <= CFG.sameDays) ? null : estimate;
  }

  /**
   * Asks for the coins whose turn it is. A coin that fails is asked for again an hour later and does not hold up the others; when
   * CoinGecko refuses the key or the pace, or fails several times in a row, the rest waits for the next round too.
   */
  async refresh(coins: readonly { symbol: string; price: number }[]): Promise<void> {
    const { source, log } = this.options;
    if (!source || this.running || this.stopped) return;
    this.running = true;
    try {
      const due = coins.filter(({ symbol }) => this.options.now() - (this.all().get(symbol)?.checkedTs ?? 0) >= CFG.checkDays * DAY_MS);
      if (due.length === 0) return;
      const failedBefore = this.failing;
      this.failing = new Set();
      due.sort((a, b) => Number(failedBefore.has(a.symbol)) - Number(failedBefore.has(b.symbol)));
      // looked up every time: an id found by a chance price does not stay for ever
      const ids = await this.identify(due, source);
      let failures = 0;
      for (const { symbol } of due) {
        if (this.stopped) return;
        const coinId = ids.get(symbol);
        if (!coinId) {
          this.saveMissing(symbol);
          continue;
        }
        try {
          const { firstDay, supply } = await source.dailySupply(coinId);
          this.save(symbol, { coinId, jumps: supplyJumps(supply, firstDay), checkedTs: this.options.now() });
          failures = 0;
        } catch (error) {
          const status = error instanceof CoinGeckoError ? error.status : null;
          if (status === 404 || error instanceof ZodError) this.saveMissing(symbol);
          else {
            if (status !== null && REFUSED.includes(status)) throw error;
            this.failing.add(symbol);
            if (!failedBefore.has(symbol) && ++failures >= MAX_FAILURES) throw error;
          }
          log.warn("pumps: unlocks of a coin not loaded", { symbol, error: error instanceof ZodError ? "unexpected format" : String(error) });
        }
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

  /**
   * Not on CoinGecko, or not at this price: a fast move can do that, so it is looked for again after a day, and what was known of
   * its unlocks stays. Jumps that are no longer renewed give no date once theirs has passed.
   */
  private saveMissing(symbol: string): void {
    const { coinId, jumps } = this.all().get(symbol) ?? { coinId: null, jumps: [] };
    this.save(symbol, { coinId, jumps, checkedTs: this.options.now() - (CFG.checkDays - 1) * DAY_MS });
  }

  private save(symbol: string, known: Known): void {
    this.options.db().prepare(
      `INSERT INTO pump_unlocks (symbol, coin_id, jumps, checked_ts) VALUES (?, ?, ?, ?)
       ON CONFLICT (symbol) DO UPDATE SET coin_id = excluded.coin_id, jumps = excluded.jumps, checked_ts = excluded.checked_ts`,
    ).run(symbol, known.coinId, JSON.stringify(known.jumps), known.checkedTs);
    this.all().set(symbol, known);
  }
}
