import { DEFAULTS } from "@/config/defaults";
import { impulseCondition, ImpulseWindow, type ImpulseMode } from "@/lib/screener/impulse";
import { minutePath } from "@/lib/screener/minute-path";
import type { Candle } from "@/lib/types";
import { fibLevels, type FibLevel } from "./levels";

const CFG = DEFAULTS.fib.pullback;

/** A price and the open time of its 1m candle, ms. */
export interface LegPoint { t: number; price: number }

/** An Impulse from its beginning `a` to its farthest price `b`, and the levels of the way back. */
export interface ImpulsePullback {
  up: boolean;
  a: LegPoint;
  b: LegPoint;
  levels: FibLevel[];
}

/**
 * The Impulse whose pullback is on the chart, from the last `historyMin` 1m candles. The price goes through each minute as in
 * the backtest, and the Impulse is the screener's own (turnover aside: the trader has chosen the coin). It holds for `liveMin`
 * from its Signal while the price is not back at the beginning. Of several the earliest that holds: a pullback that is an
 * Impulse the other way must not take the grid away.
 */
export function impulsePullback(candles: readonly Candle[], mode: ImpulseMode, tickSize: number | string): ImpulsePullback | null {
  const path = candles.flatMap((c) => minutePath(c).map(({ sec, price }) => ({ t: c.t, sec: c.t / 1000 + sec, price })));
  const last = path.at(-1);
  if (!last) return null;
  const window = new ImpulseWindow();
  let side: "long" | "short" | null = null;
  for (const [i, { sec, price }] of path.entries()) {
    // the seconds left out had the price before this one
    if (i > 0) window.push(sec - 1, path[i - 1].price);
    window.push(sec, price);
    const metrics = window.metrics(price);
    const now = (metrics && impulseCondition(metrics, mode)?.side) ?? null;
    const raised = now !== null && now !== side;
    side = now;
    if (!raised || last.sec - sec >= CFG.liveMin * 60) continue;
    const up = now === "long";
    const beyond = (x: number, y: number) => (up ? x < y : x > y);
    let a = i; // of equal prices the earliest: a candle opens where the one with the extreme closed
    for (let k = i - 1; k >= 0 && sec - path[k].sec <= CFG.beforeMin * 60; k--) if (!beyond(path[a].price, path[k].price)) a = k;
    let b = a;
    let holds = true;
    for (let k = a + 1; k < path.length && holds; k++) {
      if (k > i && !beyond(path[a].price, path[k].price)) holds = false;
      else if (beyond(path[b].price, path[k].price)) b = k;
    }
    if (!holds) continue;
    const [from, to] = [path[a], path[b]];
    const range = { high: Math.max(from.price, to.price), low: Math.min(from.price, to.price), up };
    return {
      up, a: { t: from.t, price: from.price }, b: { t: to.t, price: to.price },
      levels: fibLevels(range, "retracement", CFG.levels, tickSize),
    };
  }
  return null;
}
