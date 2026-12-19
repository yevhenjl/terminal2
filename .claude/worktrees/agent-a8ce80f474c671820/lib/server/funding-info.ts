import { DEFAULTS } from "@/config/defaults";
import { fundingIntervalHours, parseFundingInfo } from "@/lib/exchange/binance/funding";
import { fetchBinance } from "@/lib/exchange/binance/rest";
import { consoleLogger, type Logger } from "@/lib/log";

/** The upstream refused with a ready-made response (429 / 418 with Retry-After, 502); the route passes it on. */
export class UpstreamResponseError extends Error {
  constructor(readonly response: Response) {
    super(`Binance answered ${response.status}`);
  }
}

export interface FundingInfoCacheOptions {
  load: () => Promise<Map<string, number>>;
  now?: () => number;
  log?: Logger;
}

/** `GET /fapi/v1/fundingInfo` held in memory for `rest.fundingInfoCacheMin` (PRD §2: cached 1 h). */
export class FundingInfoCache {
  private data: { at: number; info: Map<string, number> } | null = null;
  private inflight: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly log: Logger;

  constructor(private readonly opts: FundingInfoCacheOptions) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? consoleLogger;
  }

  async intervalHours(symbol: string): Promise<number> {
    const ttlMs = DEFAULTS.rest.fundingInfoCacheMin * 60_000;
    if (!this.data || this.now() - this.data.at > ttlMs) await this.refresh();
    if (!this.data) throw new Error("fundingInfo unavailable");
    return fundingIntervalHours(this.data.info, symbol);
  }

  private refresh(): Promise<void> {
    this.inflight ??= this.opts
      .load()
      .then((info) => { this.data = { at: this.now(), info }; })
      .catch((error: unknown) => {
        // Serve stale data rather than none; without any data the caller sees the error
        if (!this.data) throw error;
        this.log.warn("fundingInfo refresh failed, serving stale data", { error: String(error) });
      })
      .finally(() => { this.inflight = null; });
    return this.inflight;
  }
}

export async function loadFundingInfo(): Promise<Map<string, number>> {
  const result = await fetchBinance("/fapi/v1/fundingInfo", {}, { weight: 0 });
  if (!result.ok) throw new UpstreamResponseError(result.error);
  try {
    return parseFundingInfo(await result.response.json());
  } catch {
    throw new UpstreamResponseError(Response.json({ error: "unexpected fundingInfo format from Binance" }, { status: 502 }));
  }
}
