import { randomUUID } from "node:crypto";
import { DEFAULTS } from "@/config/defaults";
import type { MiniTicker } from "@/lib/exchange/binance/tickers";
import { consoleLogger, type Logger } from "@/lib/log";
import { costShare } from "@/lib/reversal/plan";
import type { Candle } from "@/lib/types";
import type { TradeStore } from "./store";
import { advance, candleBar, isOver, maxHoldMs, PEER_LEAD_MIN, peerGross, type JournalTrade, type NewTrade, type ServerContext } from "./trade";

const CFG = DEFAULTS.trades;
const MIN_MS = 60_000;

export interface TradeJournalOptions {
  /** Opened at the first use. */
  store: () => TradeStore;
  /** 1m candles from `startTime` on, ascending, the forming one too. */
  loadMinutes: (symbol: string, startTime: number, limit: number) => Promise<Candle[]>;
  /** Coins to compare with: «Монеты в игре» of now. */
  peers: () => string[];
  context: (symbol: string) => ServerContext | null;
  /** Exchange time, ms. */
  now: () => number;
  log?: Logger;
}

/** A request the journal refuses; `status` is the HTTP answer. */
export class TradeError extends Error {
  constructor(readonly status: 404 | 409, message: string) {
    super(message);
  }
}

/**
 * «Журнал»: plans of the manual calculator followed to their end with the tab closed. It enters at its own price of this very
 * second, so no plan can be recorded with what came later. Every `!miniTicker@arr` frame moves the trades on; after a restart or a gap in the frames
 * the 1m candles of that time are read first.
 */
export class TradeJournal {
  /** Those that go on, and closed ones still to be compared. */
  private readonly live = new Map<string, JournalTrade>();
  /** Trades whose last minutes nobody saw: live prices wait until the candles are read. */
  private readonly behind = new Set<string>();
  private readonly busy = new Set<string>();
  private readonly retryAt = new Map<string, number>();
  private readonly prices = new Map<string, number>();
  private frameAt = -Infinity;
  private savedAt = -Infinity;
  private started = false;
  private loaded = false;
  private readonly log: Logger;

  constructor(private readonly opts: TradeJournalOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.load();
  }

  /** What was seen last is written: the next start reads the candles from there. */
  stop(): void {
    if (!this.started) return;
    this.started = false;
    for (const trade of this.live.values()) this.write(trade);
  }

  /** The newest first. */
  all(): JournalTrade[] {
    this.load();
    // between two writes only `seenTo` is newer here
    return this.opts.store().all().map((t) => this.live.get(t.id) ?? t);
  }

  /** Those that go on or wait for their limit, from memory: the plan cards ask for them every 10 seconds. */
  open(): JournalTrade[] {
    this.load();
    return [...this.live.values()].filter((t) => !isOver(t));
  }

  create({ book, ...plan }: NewTrade): JournalTrade {
    this.load();
    const now = Math.round(this.opts.now());
    const price = this.prices.get(plan.symbol);
    if (price === undefined || now - this.frameAt > CFG.gapSec * 1000) throw new TradeError(409, "нет свежей цены с биржи, запись невозможна");
    if ([...this.live.values()].filter((t) => !isOver(t)).length >= CFG.maxOpen) throw new TradeError(409, `не больше ${CFG.maxOpen} открытых записей`);
    const d = plan.side === "long" ? 1 : -1;
    if (d * (price - plan.sl) <= 0) throw new TradeError(409, "цена уже за стопом");
    const limit = d * (price - plan.entry) > CFG.limitFromShare * price;
    if (!limit && d * (plan.tp[0] - price) <= 0) throw new TradeError(409, "цена уже за тейком");
    const entry = limit ? plan.entry : price;
    // the size is the one of the card, counted from the entry of the plan
    const lossFrom = (at: number) => Math.abs(at - plan.sl) + costShare(plan.costs) * at;
    const trade: JournalTrade = {
      ...plan, id: randomUUID(), kind: limit ? "limit" : "market", state: limit ? "waiting" : "open", entry,
      ...(plan.riskUsdt !== undefined && { riskUsdt: plan.riskUsdt * (lossFrom(entry) / lossFrom(plan.entry)) }),
      createdTs: now, filledTs: limit ? null : now, closedTs: null, exits: [], seenTo: now, context: { book, server: this.opts.context(plan.symbol) },
      peers: pick(this.opts.peers().filter((s) => s !== plan.symbol), CFG.peers), control: null,
    };
    this.opts.store().save(trade);
    this.live.set(trade.id, trade);
    return trade;
  }

  remove(id: string): void {
    this.load();
    if (!this.opts.store().remove(id)) throw new TradeError(404, "нет такой записи");
    this.live.delete(id);
    this.behind.delete(id);
  }

  /** One `!miniTicker@arr` frame. */
  onPrices(ticks: readonly Pick<MiniTicker, "symbol" | "last" | "ts">[]): void {
    const now = this.opts.now();
    if (now - this.frameAt > CFG.gapSec * 1000) for (const t of this.live.values()) if (!isOver(t)) this.behind.add(t.id);
    this.frameAt = now;
    for (const { symbol, last } of ticks) this.prices.set(symbol, last);
    if (!this.started) return;
    for (const trade of [...this.live.values()]) {
      if (isOver(trade)) this.compare(trade, now);
      else if (this.behind.has(trade.id)) this.attempt(trade.id, now, () => this.catchUp(trade.id));
      else {
        const price = this.prices.get(trade.symbol);
        if (price !== undefined) this.put(trade, advance(trade, { t: now, end: now, o: null, h: price, l: price, c: price }));
      }
    }
    if (now - this.savedAt < CFG.saveSec * 1000) return;
    this.savedAt = now;
    for (const trade of this.live.values()) if (!isOver(trade)) this.write(trade);
  }

  private load(): void {
    if (this.loaded) return;
    for (const trade of this.opts.store().unfinished()) {
      this.live.set(trade.id, trade);
      if (!isOver(trade)) this.behind.add(trade.id);
    }
    this.loaded = true;
  }

  /**
   * Reads the minutes since `seenTo`. The candle of the recording itself also holds prices from before it, and that of TP1 from before
   * the stop went to break-even: what they decide is marked.
   */
  private async catchUp(id: string): Promise<void> {
    const { symbol, seenTo, createdTs, exit } = this.live.get(id)!;
    const askedAt = this.opts.now();
    const limit = Math.ceil((CFG.limitHours * 60 * MIN_MS + maxHoldMs({ exit })) / MIN_MS) + 2;
    const candles = await this.opts.loadMinutes(symbol, Math.floor(seenTo / MIN_MS) * MIN_MS, limit);
    let trade = this.live.get(id);
    if (!trade) return; // removed meanwhile
    const before = trade;
    for (const candle of candles) {
      const bar = candleBar(candle);
      const next: JournalTrade = advance(trade, { ...bar, end: Math.min(bar.end, Math.max(askedAt, bar.t)) });
      const decided: boolean = next.state !== trade.state || next.exits.length !== trade.exits.length;
      const old = candle.t < createdTs || (before.exits.length > 0 && candle.t < seenTo);
      trade = decided && old ? { ...next, uncertain: true } : next;
    }
    this.behind.delete(id);
    this.put(before, isOver(trade) ? trade : { ...trade, seenTo: Math.max(trade.seenTo, askedAt) });
  }

  /** Once the longest it could last is over, the same trade on the other coins. */
  private compare(trade: JournalTrade, now: number): void {
    if (trade.state === "missed" || trade.control !== null) return void this.live.delete(trade.id);
    if (now < trade.filledTs! + maxHoldMs(trade) + 2 * MIN_MS) return;
    this.attempt(trade.id, now, async () => {
      const from = (Math.floor(trade.filledTs! / MIN_MS) - PEER_LEAD_MIN) * MIN_MS;
      const limit = PEER_LEAD_MIN + maxHoldMs(trade) / MIN_MS + 2;
      const answers = await Promise.allSettled(trade.peers.map((symbol) => this.opts.loadMinutes(symbol, from, limit)));
      if (answers.length > 0 && answers.every((a) => a.status === "rejected")) throw new Error("no candles of the other coins");
      const results = answers.flatMap((a) => (a.status === "fulfilled" ? [peerGross(trade, a.value)] : [])).filter((r) => r !== null);
      if (!this.live.has(trade.id)) return;
      this.live.delete(trade.id);
      this.write({ ...trade, control: { n: results.length, gross: results.length ? results.reduce((s, r) => s + r, 0) / results.length : null } });
    });
  }

  /** One request at a time for a trade, and after a failure a pause. */
  private attempt(id: string, now: number, job: () => Promise<void>): void {
    if (this.busy.has(id) || now < (this.retryAt.get(id) ?? -Infinity)) return;
    this.busy.add(id);
    void job().then(() => { this.retryAt.delete(id); }, (error: unknown) => {
      this.retryAt.set(id, this.opts.now() + CFG.retrySec * 1000);
      this.log.warn("trades: candles not loaded, trying again", { id, error: String(error) });
    }).finally(() => this.busy.delete(id));
  }

  private put(before: JournalTrade, after: JournalTrade): void {
    if (after === before) return;
    this.live.set(after.id, after);
    if (after.state !== before.state || after.exits.length !== before.exits.length) this.write(after);
  }

  private write(trade: JournalTrade): void {
    try {
      this.opts.store().save(trade);
    } catch (error) {
      // the next write of this trade has it all: `saveSec` later, or when it changes
      this.log.warn("trades: write failed", { id: trade.id, error: String(error) });
    }
  }
}

/** `n` of them at random. */
function pick(from: readonly string[], n: number): string[] {
  const left = [...from];
  const out: string[] = [];
  while (out.length < n && left.length > 0) out.push(...left.splice(Math.floor(Math.random() * left.length), 1));
  return out;
}
