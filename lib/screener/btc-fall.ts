// «Падение вместе с BTC» (PRD §10.2.2, H34): a coin that fell sharply within one minute while BTC fell too, and is still down when
// the minute closes. The one entry of the terminal that held on data it was not made on (`.scratch/btc-fall/RESULTS.md`), and only
// at once: a minute later nothing is left of it. The rule is judged on the exchange's own 1m candles, as it was tested.

import { DEFAULTS } from "@/config/defaults";
import { tfMs } from "@/lib/chart/countdown";
import { makeHint } from "@/lib/hints/rules";
import { roundToTick } from "@/lib/fib/levels";
import type { Logger } from "@/lib/log";
import type { Candle, Hint } from "@/lib/types";

const CFG = DEFAULTS.screener.btcFall;
const MIN_MS = 60_000;
/** How many 1m candles the rule needs: those of the average, the minute itself and the forming one, which comes with them. */
export const FALL_CANDLES = CFG.atrBars + 2;
// 0.8 of a depth may come out a hair below 0.8
const EPS = 1e-9;

export interface Fall {
  /** From the close of the minute before to the close of this one, percent. */
  pct: number;
  price: number;
  take: number;
  stop: number;
}

/** What the prices of the stream say of a coin at the end of a minute. */
export interface FallMarket {
  symbol: string;
  quoteVolume24h: number;
  movePct: number;
}

export interface ToldFall extends Fall {
  symbol: string;
  /** The open of the minute. */
  t: number;
  /** How many coins fell like this in it, those not told of as well. */
  coins: number;
}

/** The candles from `count` before the minute `t` to it, or null when one is missing. */
function upTo(minutes: readonly Candle[], t: number, count: number): readonly Candle[] | null {
  const from = t - count * MIN_MS;
  const found = minutes.filter((c) => c.t >= from && c.t <= t);
  return found.length === count + 1 ? found : null;
}

/** The rule for the minute that opened at `t`; null when the coin did not fall like this, or a candle is missing. */
export function btcFall(minutes: readonly Candle[], btc: readonly Candle[], t: number): Fall | null {
  const own = upTo(minutes, t, CFG.atrBars);
  const other = upTo(btc, t, 1);
  if (!own || !other) return null;
  if (1 - other[1].l / other[0].c < CFG.btcPct / 100 - EPS) return null;
  const before = own.slice(0, -1);
  const minute = own[own.length - 1];
  const take = before[before.length - 1].c;
  const average = before.reduce((sum, c) => sum + (c.h - c.l) / c.c, 0) / before.length;
  const depth = Math.max(CFG.atrTimes * average, CFG.minDepthPct / 100);
  const level = take * (1 - depth);
  if (minute.l >= level * (1 - CFG.throughPct / 100)) return null;
  const fallen = 1 - minute.c / take;
  if (fallen < CFG.closeShare * depth - EPS) return null;
  const stop = level * (1 - CFG.stopDepths * depth);
  return minute.c <= stop ? null : { pct: -fallen * 100, price: minute.c, take, stop };
}

export interface BtcFallOptions {
  /** The last `FALL_CANDLES` 1m candles of a coin. */
  loadMinutes: (symbol: string) => Promise<Candle[]>;
  /** The coins to tell of, the deepest first; once a minute at the most. */
  onFalls: (falls: ToldFall[]) => void;
  log: Logger;
}

/** Picks the coins by the prices of the stream when a minute closes, and judges them on their candles. */
export class BtcFallWatch {
  /** How far back the Hints of a coin keep a new one silent: `toldOf` needs them after a restart. */
  static readonly memoryMs = CFG.repeatMin * MIN_MS;

  /** The minute of the last look; the one a start falls into is not judged. */
  private minute: number | null = null;
  private readonly told = new Map<string, number>();

  constructor(private readonly opts: BtcFallOptions) {}

  toldOf(symbol: string, ts: number): void {
    this.told.set(symbol, Math.max(ts, this.told.get(symbol) ?? -Infinity));
  }

  /** Every second. `live`: the prices of the whole last minute are known. `read` is asked once a minute; BTC by its low, percent. */
  step(ts: number, live: boolean, read: () => { btcLowPct: number | null; coins: readonly FallMarket[] }): void {
    const minute = Math.floor(ts / MIN_MS);
    const last = this.minute;
    this.minute = minute;
    if (last === null || minute !== last + 1 || !live) return;
    const { btcLowPct, coins } = read();
    if (btcLowPct === null || btcLowPct > -CFG.look.btcPct) return;
    for (const [symbol, at] of this.told) if (ts - at >= BtcFallWatch.memoryMs) this.told.delete(symbol);
    const fallen = coins
      .filter((c) => c.movePct <= -CFG.look.movePct && c.quoteVolume24h >= CFG.minQuoteVol24h && c.symbol !== DEFAULTS.rating.benchmark && !this.told.has(c.symbol))
      .sort((a, b) => a.movePct - b.movePct)
      .slice(0, CFG.look.maxRequests);
    if (fallen.length === 0) return;
    this.judge(fallen.map((c) => c.symbol), last * MIN_MS, ts).catch((error) => this.opts.log.warn("screener: falls with BTC failed", { error: String(error) }));
  }

  private async judge(symbols: string[], t: number, ts: number): Promise<void> {
    const candles = await this.load([DEFAULTS.rating.benchmark, ...symbols]);
    const btc = candles.get(DEFAULTS.rating.benchmark) ?? [];
    const falls = symbols.flatMap((symbol) => {
      const fall = btcFall(candles.get(symbol) ?? [], btc, t);
      return fall ? [{ symbol, t, ...fall }] : [];
    }).sort((a, b) => a.pct - b.pct);
    if (falls.length === 0) return;
    const shown = falls.slice(0, CFG.showTop).map((fall) => ({ ...fall, coins: falls.length }));
    for (const { symbol } of shown) this.toldOf(symbol, ts);
    this.opts.onFalls(shown);
  }

  /** What came within the time given; a coin that failed or was too slow is left out. */
  private async load(symbols: readonly string[]): Promise<Map<string, Candle[]>> {
    const loaded = new Map<string, Candle[]>();
    let next = 0;
    let over = false;
    const worker = async () => {
      while (!over && next < symbols.length) {
        const symbol = symbols[next++];
        try {
          const candles = await this.opts.loadMinutes(symbol);
          if (!over) loaded.set(symbol, candles);
        } catch {
          // counted below
        }
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, CFG.look.timeoutMs); });
    await Promise.race([Promise.all(Array.from({ length: CFG.look.concurrency }, worker)), timeout]);
    over = true;
    clearTimeout(timer);
    if (loaded.size < symbols.length) this.opts.log.warn("screener: falls with BTC, some candles did not come", { asked: symbols.length, loaded: loaded.size });
    return loaded;
  }
}

/** `tickSize`: the stop is a computed price, the others are prices of the exchange. */
export function btcFallHint({ symbol, t, pct, price, take, stop, coins }: ToldFall, ts: number, tickSize: string | undefined): Hint {
  const candle = tfMs("5m");
  return makeHint({
    ruleId: "H34", ts, symbol, tf: "5m", candleTime: Math.floor(t / candle) * candle, eventId: `fall1m-${symbol}-${t}`,
    payload: { symbol, side: "long", pct: Math.round(pct * 100) / 100, price, take, stop: tickSize === undefined ? stop : roundToTick(stop, tickSize), coins },
  });
}
