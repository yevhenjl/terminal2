import { DEFAULTS } from "@/config/defaults";
import { atrWilder } from "@/lib/indicators/core";
import type { Candle } from "@/lib/types";
import type { Minutes } from "./history";
import { BAR_MS } from "./params";
import { PLAN_MIN, PLAN_VARIANTS, tradePlanned, type PlanPrices, type PlanResult } from "./plan-trade";
import { joined } from "./series";

const MIN_MS = 60_000;
const BAR_MIN = BAR_MS / MIN_MS;

/** A coin of the run over its period, every minute in its place; NaN where the history has none. */
interface Coin {
  o: Float32Array;
  h: Float32Array;
  l: Float32Array;
  c: Float32Array;
  /** ATR₅ at the open of each 5m candle, and whether the coin was in the Universe then. */
  atr: Float32Array;
  member: Uint8Array;
}

/**
 * The other coins at the moment of a plan: its baseline (PRD §12.3) is the same side with the stop and the takes at the same
 * distances in ATR₅ on every other coin of the Universe. The distances are known only once a plan is there, so unlike
 * `Baseline` this keeps the minutes of all coins (16 bytes each: 100 MB for 50 coins over 90 days).
 */
export class PlanMarket {
  private readonly coins = new Map<string, Coin>();
  private readonly bars: number;

  /** For plans in [from; to). */
  constructor(private readonly from: number, to: number) {
    this.bars = Math.ceil((to - from) / BAR_MS);
  }

  /** Takes a coin in; `member` is told later, bar by bar. */
  add(symbol: string, { t, o, h, l, c }: Minutes): void {
    const size = this.bars * BAR_MIN + PLAN_MIN;
    const column = () => new Float32Array(size).fill(NaN);
    const coin: Coin = { o: column(), h: column(), l: column(), c: column(), atr: new Float32Array(this.bars).fill(NaN), member: new Uint8Array(this.bars) };
    const candles: Candle[] = [];
    for (let i = 0; i < t.length; i++) {
      const at = (t[i] - this.from) / MIN_MS;
      if (at >= size) break;
      if (at >= 0) [coin.o[at], coin.h[at], coin.l[at], coin.c[at]] = [o[i], h[i], l[i], c[i]];
      const start = Math.floor(t[i] / BAR_MS) * BAR_MS;
      const minute: Candle = { t: start, o: o[i], h: h[i], l: l[i], c: c[i], v: 0, qv: 0, takerBuyQv: 0, trades: 0, closed: true };
      const last = candles.at(-1);
      if (last?.t === start) candles[candles.length - 1] = joined(last, minute, start, true);
      else candles.push(minute);
    }
    const atrs = atrWilder(candles, DEFAULTS.reversal.leg.atrPeriod);
    // what closed is known from the open of the next candle on
    candles.forEach((candle, i) => {
      const bar = (candle.t - this.from) / BAR_MS + 1;
      if (bar >= 0 && bar < this.bars) coin.atr[bar] = atrs[i] ?? NaN;
    });
    this.coins.set(symbol, coin);
  }

  setMember(symbol: string, t: number): void {
    const bar = (t - this.from) / BAR_MS;
    if (bar >= 0 && bar < this.bars) this.coins.get(symbol)!.member[bar] = 1;
  }

  /** Calls `visit` with what the plan of `symbol` gives on every other coin of the Universe, for each of `PLAN_VARIANTS`. */
  others(symbol: string, t: number, plan: PlanPrices & { atr: number }, costs: readonly number[], visit: (variant: number, result: PlanResult) => void): void {
    const first = (t - this.from) / MIN_MS;
    const bar = Math.floor(first / BAR_MIN);
    for (const [other, coin] of this.coins) {
      const atr = coin.atr[bar];
      if (other === symbol || !coin.member[bar] || !(atr > 0) || !whole(coin.o, first)) continue;
      const entry = coin.o[first];
      const at = (price: number) => entry + ((price - plan.entry) * atr) / plan.atr;
      const scaled: PlanPrices = {
        side: plan.side, entry, sl: at(plan.sl), tp: [at(plan.tp[0]), at(plan.tp[1]), at(plan.tp[2])], limit: plan.limit === null ? null : at(plan.limit),
      };
      PLAN_VARIANTS.forEach((variant, i) => {
        const result = tradePlanned(coin, first, scaled, variant, costs[i]);
        if (result) visit(i, result);
      });
    }
  }
}

/** Every minute of the longest plan is there. */
function whole(o: Float32Array, first: number): boolean {
  for (let i = first; i < first + PLAN_MIN; i++) if (Number.isNaN(o[i])) return false;
  return true;
}
