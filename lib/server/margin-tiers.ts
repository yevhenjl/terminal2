import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { BINANCE_MARGIN_TIERS } from "@/lib/exchange/binance/endpoints";
import { fixturesEnabled } from "@/lib/fixtures/server";
import { consoleLogger, type Logger } from "@/lib/log";
import type { MarginTier } from "@/lib/reversal/trade-check";

const CFG = DEFAULTS.reversal.check.margin;

const table = z.object({
  data: z.object({
    brackets: z.array(z.object({
      symbol: z.string(),
      riskBrackets: z.array(z.object({
        bracketNotionalCap: z.number().positive(),
        // a rate of 1 or more would mean that the table no longer holds shares
        bracketMaintenanceMarginRate: z.number().positive().lt(1),
        maxOpenPosLeverage: z.number().min(1).max(1000),
      })).min(1),
    })).min(1),
  }),
});

/** Binance's table as tiers by symbol, ascending by size. Throws on another format: the page then says «нет данных». */
export function parseMarginTiers(body: unknown): Map<string, MarginTier[]> {
  return new Map(table.parse(body).data.brackets.map(({ symbol, riskBrackets }) => [
    symbol,
    riskBrackets.map((b) => ({ maxNotional: b.bracketNotionalCap, rate: b.bracketMaintenanceMarginRate, maxLeverage: b.maxOpenPosLeverage }))
      .sort((p, q) => p.maxNotional - q.maxNotional),
  ]));
}

export interface MarginTiersCacheOptions {
  load: () => Promise<Map<string, MarginTier[]>>;
  now?: () => number;
  log?: Logger;
}

/** The table held in memory for `cacheMin`. After a failure the address is left alone for `retrySec`; old data goes on being served. */
export class MarginTiersCache {
  private data: { at: number; tiers: Map<string, MarginTier[]> } | null = null;
  private failedAt: number | null = null;
  private inflight: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly log: Logger;

  constructor(private readonly opts: MarginTiersCacheOptions) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? consoleLogger;
  }

  /** Null when the table has no such symbol; throws while there is no table at all. */
  async of(symbol: string): Promise<MarginTier[] | null> {
    const old = !this.data || this.now() - this.data.at > CFG.cacheMin * 60_000;
    const resting = this.failedAt !== null && this.now() - this.failedAt < CFG.retrySec * 1000;
    if (old && !resting) await this.refresh();
    if (!this.data) throw new Error("margin tiers unavailable");
    return this.data.tiers.get(symbol) ?? null;
  }

  private refresh(): Promise<void> {
    this.inflight ??= this.opts.load()
      .then((tiers) => { this.data = { at: this.now(), tiers }; this.failedAt = null; })
      .catch((error: unknown) => {
        this.failedAt = this.now();
        this.log.warn("margin tiers did not load", { error: String(error), stale: this.data !== null });
      })
      .finally(() => { this.inflight = null; });
    return this.inflight;
  }
}

/** Not `fetchBinance`: another host, outside the request weight of the API. With FIXTURES=1 nothing may leave the process. */
export async function loadMarginTiers(): Promise<Map<string, MarginTier[]>> {
  if (fixturesEnabled()) throw new Error("not in the recording");
  const res = await fetch(BINANCE_MARGIN_TIERS, { cache: "no-store", signal: AbortSignal.timeout(CFG.timeoutMs) });
  if (!res.ok) throw new Error(`answered ${res.status}`);
  return parseMarginTiers(await res.json());
}
