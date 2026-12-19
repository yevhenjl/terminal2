import { DEFAULTS } from "@/config/defaults";
import type { SymbolInfo } from "@/lib/exchange/binance/symbols";
import { fetchBybit } from "@/lib/exchange/bybit/rest";
import { mapToBybit, parseInstrumentsPage, type BybitInstrument, type BybitMapping } from "@/lib/exchange/bybit/symbols";
import { BybitTickerStore } from "@/lib/exchange/bybit/tickers";
import { consoleLogger, type Logger } from "@/lib/log";
import type { WsManager, WsProtocol } from "@/lib/ws/ws-manager";

const CFG = DEFAULTS.bybit;
const MIN = 60_000;

/** Bybit V5 public linear stream: `{ op, args, req_id }`, replies `{ success, op, … }`, ping every 20 s. */
export const BYBIT_PROTOCOL: WsProtocol = {
  // Every route is one more connection to the same endpoint: routes only split the topics
  url: (baseUrl) => `${baseUrl.replace(/\/$/, "")}/v5/public/linear`,
  command: (op, args, id) => JSON.stringify({ op, args, req_id: String(id) }),
  subscribeChunk: CFG.subscribeChunk,
  probe: (id) => JSON.stringify({ op: "ping", req_id: String(id) }),
  heartbeatSec: CFG.pingSec,
  reply: (message) => {
    if (typeof message !== "object" || message === null || !("op" in message) || !("success" in message)) return null;
    const { success, req_id: reqId } = message as { success: unknown; req_id?: unknown };
    const id = typeof reqId === "string" && reqId !== "" ? Number(reqId) : NaN;
    return { rejected: success !== true, ...(Number.isInteger(id) && { id }) };
  },
};

/** `/v5/market/instruments-info?category=linear`, every page, TRADING USDT perpetuals only. */
export async function loadBybitInstruments(fetch: typeof fetchBybit = fetchBybit): Promise<BybitInstrument[]> {
  const out: BybitInstrument[] = [];
  let cursor = "";
  for (let page = 0; page < 20; page++) {
    const result = await fetch("/v5/market/instruments-info", {
      category: "linear", limit: String(CFG.instrumentsPageSize), ...(cursor && { cursor }),
    });
    const { instruments, nextPageCursor } = parseInstrumentsPage(result);
    out.push(...instruments);
    if (!nextPageCursor) break;
    cursor = nextPageCursor;
  }
  return out;
}

/**
 * Bybit's side of a symbol's OI: `ok` with the value in Binance's quantity units, `absent` when the symbol has
 * no unambiguous Bybit contract (its OI is Binance-only, PRD §2), `unavailable` when Bybit cannot be read now
 * (the UI shows «нет данных», ADR-0001).
 */
export type BybitLiveOi = { state: "ok"; oi: number; ts: number } | { state: "absent" } | { state: "unavailable" };

export interface BybitOiServiceOptions {
  /** A manager with the Bybit protocol; routes are `linear-0`, `linear-1`, … one connection each. */
  ws: WsManager<string>;
  /** The Binance list (cached exchangeInfo): the symbols to follow. */
  loadBinance: () => Promise<SymbolInfo[]>;
  loadInstruments: () => Promise<BybitInstrument[]>;
  /** Exchange time, ms. */
  now: () => number;
  /** False with FIXTURES=1: nothing leaves the process, so Bybit is simply unavailable. */
  enabled?: boolean;
  log?: Logger;
}

/**
 * Market-wide OI from Bybit (PRD §2, §8, §10; ADR-0001): maps the Binance list onto Bybit, subscribes
 * `tickers.{symbol}` for every mapped symbol and keeps their OI, plus one sample a minute for the
 * «изменение OI за 15 мин» column. The terminal never switches exchanges: when Bybit is down its values are
 * simply unavailable.
 */
export class BybitOiService {
  private readonly store = new BybitTickerStore();
  private mappingValue: Map<string, BybitMapping> | null = null;
  private mappingLoad: Promise<Map<string, BybitMapping> | null> | null = null;
  /** When the last mapping load failed: route handlers do not retry within `screener.loadRetrySec`. */
  private mappingFailedAt = -Infinity;
  /** Bybit symbol → the route (connection) that carries its topic. */
  private readonly routeOf = new Map<string, string>();
  private readonly unsubscribers = new Map<string, () => void>();
  private topicsKey = "";
  /** Per Binance symbol: minute → Bybit OI in Binance units, the first value seen in that minute (47 minutes kept). */
  private readonly samples = new Map<string, Map<number, number>>();
  private started = false;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private sampleTimer: ReturnType<typeof setInterval> | null = null;
  private readonly log: Logger;

  constructor(private readonly opts: BybitOiServiceOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  /** Idempotent. */
  start(): void {
    if (this.started || this.opts.enabled === false) return;
    this.started = true;
    void this.refresh();
    this.sampleTimer = setInterval(() => this.sample(), 5000);
  }

  stop(): void {
    this.started = false;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    if (this.sampleTimer) clearInterval(this.sampleTimer);
    this.refreshTimer = this.sampleTimer = null;
    for (const off of this.unsubscribers.values()) off();
    this.unsubscribers.clear();
    this.topicsKey = "";
  }

  /**
   * The mapping for a Binance symbol: a mapping, `null` when the symbol is absent on Bybit, or `undefined`
   * when the mapping itself cannot be loaded (Bybit down). Loads it on first use (route handlers may come first).
   */
  async mappingFor(symbol: string): Promise<BybitMapping | null | undefined> {
    if (this.opts.enabled === false) return undefined;
    const retryAfter = this.mappingFailedAt + DEFAULTS.screener.loadRetrySec * 1000;
    const mapping = this.mappingValue ?? (Date.now() < retryAfter ? null : await this.loadMapping());
    if (!mapping) return undefined;
    return mapping.get(symbol) ?? null;
  }

  /** Bybit's current OI of a Binance symbol (PRD §8 live point of «Сумма»). */
  live(symbol: string): BybitLiveOi {
    if (this.opts.enabled === false || !this.mappingValue) return { state: "unavailable" };
    const m = this.mappingValue.get(symbol);
    if (!m) return { state: "absent" };
    const route = this.routeOf.get(m.bybitSymbol);
    const value = this.store.get(m.bybitSymbol);
    if (!route || !value || this.opts.ws.getStatus(route) !== "open") return { state: "unavailable" };
    // A subscription that died quietly (rejected after a reconnect, contract settled) must not freeze the sum
    if (Date.now() - value.seenAt > CFG.staleSec * 1000) return { state: "unavailable" };
    return { state: "ok", oi: value.oi * m.qtyMultiplier, ts: value.ts };
  }

  /**
   * «Изменение OI за 15 мин» (PRD §10.2) in percent: Bybit's OI now against the sample of 15 minutes ago, in
   * contracts so that price moves do not count. Null when Bybit is unavailable, the symbol is not on Bybit,
   * or there is no sample from back then.
   */
  change15mPct(symbol: string): number | null {
    return this.changePct(symbol, CFG.oiChangeMin);
  }

  /**
   * Bybit's OI change over `minutes` in percent (15 for the Impulse column, 45 = three 15m candles for the
   * Breakout, PRD §10.3); same rules as `change15mPct`.
   */
  changePct(symbol: string, minutes: number): number | null {
    const now = this.live(symbol);
    if (now.state !== "ok") return null;
    const minute = Math.floor(this.opts.now() / MIN);
    // the sample of `minutes` ago, or of the minute before if that one was missed (a reconnect, a stalled loop)
    const byMinute = this.samples.get(symbol);
    const before = byMinute?.get(minute - minutes) ?? byMinute?.get(minute - minutes - 1);
    if (before === undefined || before <= 0) return null;
    return (now.oi / before - 1) * 100;
  }

  /**
   * One sample per mapped symbol and minute: the first value seen in it, so the change spans 15 to 16 minutes,
   * never less. Samples older than the window are dropped.
   */
  sample(): void {
    if (!this.mappingValue) return;
    const minute = Math.floor(this.opts.now() / MIN);
    for (const symbol of this.mappingValue.keys()) {
      const live = this.live(symbol);
      if (live.state !== "ok") continue;
      let byMinute = this.samples.get(symbol);
      if (!byMinute) this.samples.set(symbol, (byMinute = new Map()));
      if (!byMinute.has(minute)) byMinute.set(minute, live.oi);
      for (const m of byMinute.keys()) if (m < minute - Math.max(CFG.oiChangeMin, CFG.oiSampleKeepMin) - 1) byMinute.delete(m);
    }
    for (const symbol of this.samples.keys()) if (!this.mappingValue.has(symbol)) this.samples.delete(symbol);
  }

  private loadMapping(): Promise<Map<string, BybitMapping> | null> {
    this.mappingLoad ??= (async () => {
      try {
        const [binance, bybit] = await Promise.all([this.opts.loadBinance(), this.opts.loadInstruments()]);
        const mapping = mapToBybit(binance, bybit);
        this.mappingValue = mapping;
        this.mappingFailedAt = -Infinity;
        this.log.info("bybit: symbols mapped", { binance: binance.length, bybit: bybit.length, mapped: mapping.size });
        return mapping;
      } catch (error) {
        this.mappingFailedAt = Date.now();
        this.log.warn("bybit: mapping load failed", { error: String(error) });
        return null;
      } finally {
        this.mappingLoad = null;
      }
    })();
    return this.mappingLoad;
  }

  /** Reloads the mapping (hourly; on failure after `screener.loadRetrySec`) and follows it with the subscriptions. */
  private async refresh(): Promise<void> {
    const mapping = await this.loadMapping();
    if (!this.started) return;
    if (mapping) this.resubscribe([...mapping.values()].map((m) => m.bybitSymbol).sort());
    const delayMs = mapping ? CFG.instrumentsCacheMin * MIN : DEFAULTS.screener.loadRetrySec * 1000;
    this.refreshTimer = setTimeout(() => void this.refresh(), delayMs);
  }

  /** Topics split over connections of `topicsPerConnection`; the new set is subscribed before the old one is let go. */
  private resubscribe(bybitSymbols: string[]): void {
    const key = bybitSymbols.join(",");
    if (key === this.topicsKey) return;
    this.topicsKey = key;
    const previous = new Map(this.unsubscribers);
    this.unsubscribers.clear();
    this.routeOf.clear();
    for (let i = 0; i * CFG.topicsPerConnection < bybitSymbols.length; i++) {
      const route = `linear-${i}`;
      const chunk = bybitSymbols.slice(i * CFG.topicsPerConnection, (i + 1) * CFG.topicsPerConnection);
      for (const s of chunk) this.routeOf.set(s, route);
      this.unsubscribers.set(route, this.opts.ws.subscribe(route, chunk.map((s) => `tickers.${s}`), (m) => this.store.apply(m)));
    }
    for (const off of previous.values()) off();
  }
}
