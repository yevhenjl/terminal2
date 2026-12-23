// The structure break that turns «Истощение» into «Триггер» (PRD §10.7 «Триггер слома структуры»). Pure, shared with the
// backtest. By closes only, never by a tick.

import { DEFAULTS } from "@/config/defaults";
import { zigzag } from "@/lib/fib/zigzag";
import { isSwept, type SweepLevel } from "@/lib/levels/sweep";
import type { HtfLevels } from "@/lib/levels/zones";
import type { Candle } from "@/lib/types";
import { upToTop } from "./exhaustion";
import { beyond, type Move } from "./leg";

const CFG = DEFAULTS.reversal;

/**
 * The level a 1m close has to break: the last higher low (lower high) of the leg, read from the closed 1m candles given. A
 * low of the 1m ZigZag counts when it is higher than the one before it, or than A for the first one; one made after the
 * top counts too, a break of it is the earlier sign. A straight move has none: then the lowest Low of the last three
 * candles up to the top. Null without candles at the top.
 */
export function structureLevel(closed1m: readonly Candle[], move: Pick<Move, "up" | "a" | "b">): number | null {
  const { up, a, b } = move;
  const candles = closed1m.slice(-CFG.trigger.structureBars);
  const lows = zigzag(candles, DEFAULTS.fib.zigzag).pivots
    .filter((p) => p.kind === (up ? "low" : "high") && candles[p.index].t >= a.t)
    .map((p) => p.price);
  for (let j = lows.length - 1; j >= 0; j--) if (beyond(up, lows[j], lows[j - 1] ?? a.price)) return lows[j];
  const toTop = upToTop(candles, move);
  // the minute of the top may not be among them yet
  const top = (toTop.length > 0 ? toTop : candles.filter((k) => k.t < b.t)).filter((k) => k.t >= a.t).slice(-CFG.trigger.straightBars);
  if (top.length === 0) return null;
  return up ? Math.min(...top.map((k) => k.l)) : Math.max(...top.map((k) => k.h));
}

/** The newest closed 1m candle closed beyond the level, and at least 0.3·ATR₅ away from B. */
export function breaksStructure(close: number, level: number, { up, b }: Pick<Move, "up" | "b">, atr: number): boolean {
  const pullback = up ? b.price - close : close - b.price;
  return beyond(!up, close, level) && pullback >= CFG.trigger.minPullbackAtr * atr;
}

/**
 * H22 as a Trigger: the newest closed 5m candle completed a sweep of the previous day's High (Low) or of a strong HTF
 * Zone, and it was B that took the stops.
 */
export function sweepsAtTop(closed5m: readonly Candle[], levels: HtfLevels | null, { up, b }: Pick<Move, "up" | "b">): boolean {
  const candles = closed5m.slice(-(DEFAULTS.hints.sweep.insideBars + 2));
  if (!levels || candles.length < DEFAULTS.hints.sweep.insideBars + 2) return false;
  if (b.t !== candles.at(-1)!.t && b.t !== candles.at(-2)!.t) return false;
  const edge: SweepLevel["edge"] = up ? "high" : "low";
  const swept: SweepLevel[] = levels.zones
    .filter((z) => z.strength >= DEFAULTS.hints.zone.minStrength && z.role === (up ? "R" : "S"))
    .map((z) => ({ edge, price: up ? z.hi : z.lo }));
  const period = up ? levels.ph : levels.pl;
  if (period !== null) swept.push({ edge, price: period });
  return swept.some((level) => isSwept(candles, level));
}
