// «Структура» (PRD §5): equal highs / lows and their sweep, structure breaks (BOS) of 15m, 1h Order Blocks, the side of
// 1d and 4h, and the place of the price in the range of 72 hours. Pure, over closed candles only. It is shown beside the
// rest of the analysis and changes none of it: on history it had no edge (`.scratch/signal-quality/spec.md`, item 6).

import { DEFAULTS } from "@/config/defaults";
import { plainPrice } from "@/lib/chart/price-format";
import { tfMs } from "@/lib/chart/countdown";
import type { Candle, Side } from "@/lib/types";
import { atrAt } from "./sloping";
import { findPivots } from "./zones";

const CFG = DEFAULTS.levels.structure;
const M15 = tfMs("15m");

type Bar = Pick<Candle, "t" | "o" | "h" | "l" | "c">;
type Edge = "high" | "low";
/** 1: up, −1: down. */
export type Dir = 1 | -1;

/** A close beyond the last pivot. */
export interface StructureBreak {
  dir: Dir;
  /** The pivot's price and open time, and the open time of the candle that closed beyond it. */
  price: number;
  from: number;
  t: number;
}

/** What took the stops beyond equal highs or lows. */
export interface Sweep {
  /** Open time of the candle that went beyond them, and close time of the one that closed back. */
  t: number;
  at: number;
  /** The structure break that answered it, `at` is the close time of its candle; null while there is none. */
  bos: { price: number; from: number; at: number } | null;
}

/** Equal highs (EQH) or equal lows (EQL) of 15m. */
export interface EqualLevel {
  key: string;
  edge: Edge;
  /** The outer one of the two extremes. */
  price: number;
  /** Open time of the first of them. */
  t: number;
  /** Null while no candle has been beyond them. */
  swept: Sweep | null;
}

export interface OrderBlock {
  key: string;
  /** low: a rise began here, the zone is under the price; high: a fall. */
  edge: Edge;
  lo: number;
  hi: number;
  t: number;
}

export interface TrendContext {
  /** The side of the last structure break; null while the candles show none. */
  d1: Dir | null;
  h4: Dir | null;
  /** The price in the range of the last 72 closed 1h candles, 0 (its low) … 1; null when there are fewer. */
  place: number | null;
}

export interface StructureModel {
  equals: EqualLevel[];
  breaks: StructureBreak[];
  blocks: OrderBlock[];
  context: TrendContext;
}

/** The same market upside down: what is written for lows then holds for highs. */
const flip = <T extends Bar>(candles: readonly T[]): Bar[] => candles.map(({ t, o, h, l, c }) => ({ t, o: -o, h: -l, l: -h, c: -c }));
const pivotsOf = (candles: readonly Bar[], kind: Edge) => findPivots(candles as readonly Candle[], CFG.pivotK).filter((p) => p.kind === kind).map((p) => p.index);

interface FoundBreak extends StructureBreak { pivot: number; index: number }

/** Every structure break, oldest first. A pivot is known `pivotK` candles later and is broken once. */
function allBreaks(candles: readonly Bar[]): FoundBreak[] {
  const pivots = findPivots(candles as readonly Candle[], CFG.pivotK);
  const out: FoundBreak[] = [];
  let next = 0;
  let high: number | null = null;
  let low: number | null = null;
  for (let j = 0; j < candles.length; j++) {
    for (; next < pivots.length && pivots[next].index + CFG.pivotK <= j; next++) {
      if (pivots[next].kind === "high") high = pivots[next].index;
      else low = pivots[next].index;
    }
    const { t, c } = candles[j];
    if (high !== null && c > candles[high].h) {
      out.push({ dir: 1, price: candles[high].h, from: candles[high].t, t, pivot: high, index: j });
      high = null;
    } else if (low !== null && c < candles[low].l) {
      out.push({ dir: -1, price: candles[low].l, from: candles[low].t, t, pivot: low, index: j });
      low = null;
    }
  }
  return out;
}

export const findBreaks = (candles: readonly Bar[]): StructureBreak[] =>
  allBreaks(candles).map(({ dir, price, from, t }) => ({ dir, price, from, t }));

/** The close above the last high known when the lows were swept, before the low of the sweep is broken. */
function answer(candles: readonly Bar[], highs: readonly number[], beyond: number, back: number): Sweep["bos"] {
  const pivot = highs.findLast((p) => p + CFG.pivotK <= back);
  if (pivot === undefined || candles[back].c >= candles[pivot].h) return null;
  const low = Math.min(...candles.slice(beyond, back + 1).map((k) => k.l));
  for (let i = back + 1; i < candles.length && i <= back + CFG.sweepBars; i++) {
    if (candles[i].l < low) return null;
    if (candles[i].c > candles[pivot].h) return { price: candles[pivot].h, from: candles[pivot].t, at: candles[i].t + M15 };
  }
  return null;
}

/** Equal lows, the newest pair first: the whole ones, and the last ones that were swept no longer than `sweepBars` ago. */
function equalLows(candles: readonly Bar[]): Omit<EqualLevel, "edge" | "key">[] {
  const last = candles.length - 1;
  const lows = pivotsOf(candles, "low");
  const highs = pivotsOf(candles, "high");
  const whole: { price: number; t: number; tol: number }[] = [];
  let swept: { price: number; t: number; beyond: number; back: number } | null = null;
  for (let x = lows.length - 1; x > 0; x--) {
    const p = lows[x];
    const known = p + CFG.pivotK;
    if (known < 14 || p < last - CFG.lookBars - CFG.sweepBars) break;
    const tol = CFG.tolAtr * atrAt(candles as readonly Candle[], known);
    for (let y = x - 1; y >= 0 && p - lows[y] <= CFG.lookBars; y--) {
      const r = lows[y];
      if (p - r < CFG.gapBars || Math.abs(candles[p].l - candles[r].l) > tol) continue;
      const price = Math.min(candles[p].l, candles[r].l);
      const beyond = candles.findIndex((k, i) => i > r && k.l < price);
      if (beyond === -1) {
        // the same lows in other pairs are one level
        if (r >= last - CFG.lookBars && !whole.some((w) => Math.abs(w.price - price) <= Math.max(tol, w.tol))) whole.push({ price, t: candles[r].t, tol });
        continue;
      }
      if (beyond <= known || beyond - r > CFG.lookBars) continue;
      const back = [beyond, beyond + 1].find((i) => i <= last && candles[i].c > price);
      if (back !== undefined && last - back < CFG.sweepBars && (swept === null || beyond > swept.beyond)) swept = { price, t: candles[r].t, beyond, back };
    }
  }
  return [
    ...whole.map(({ price, t }) => ({ price, t, swept: null })),
    ...(swept ? [{ price: swept.price, t: swept.t, swept: { t: candles[swept.beyond].t, at: candles[swept.back].t + M15, bos: answer(candles, highs, swept.beyond, swept.back) } }] : []),
  ];
}

const positive = (price: number) => Math.abs(price);

/** EQL and EQH of closed 15m candles. */
export function findEquals(candles: readonly Bar[]): EqualLevel[] {
  return (["low", "high"] as const).flatMap((edge) =>
    equalLows(edge === "low" ? candles : flip(candles)).map(({ price, t, swept }) => ({
      key: `${edge}:${swept ? `swept:${swept.t}` : t}`, edge, price: positive(price), t,
      swept: swept && { ...swept, bos: swept.bos && { ...swept.bos, price: positive(swept.bos.price) } },
    })));
}

/**
 * The Order Blocks of closed 1h candles that are still alive: the last candle against a move at the start of it, once the
 * move has broken the structure; gone with a close beyond it or after `blockBars`.
 */
export function findBlocks(candles: readonly Bar[]): OrderBlock[] {
  const out = new Map<string, OrderBlock>();
  const last = candles.length - 1;
  const upsideDown = flip(candles);
  for (const { dir, pivot, index } of allBreaks(candles)) {
    if (last - index >= CFG.blockBars) continue;
    const bars = dir === 1 ? candles : upsideDown;
    let from = pivot;
    for (let i = pivot; i <= index; i++) if (bars[i].l < bars[from].l) from = i;
    let k = from;
    while (k > Math.max(0, from - CFG.backBars) && bars[k].c >= bars[k].o) k--;
    if (bars[k].c >= bars[k].o || bars.slice(index + 1).some((b) => b.c < bars[k].l)) continue;
    const edge = dir === 1 ? "low" : "high";
    const key = `${edge}:${candles[k].t}`;
    out.set(key, { key, edge, lo: candles[k].l, hi: candles[k].h, t: candles[k].t });
  }
  return [...out.values()];
}

export const trendSide = (candles: readonly Bar[]): Dir | null => allBreaks(candles).at(-1)?.dir ?? null;

/** Where the price is in the range of the last closed 1h candles. */
export function placeInRange(h1: readonly Bar[], price: number): number | null {
  const range = h1.slice(-CFG.rangeBars);
  if (range.length < CFG.rangeBars) return null;
  const lo = Math.min(...range.map((k) => k.l));
  const hi = Math.max(...range.map((k) => k.h));
  return hi > lo ? Math.min(1, Math.max(0, (price - lo) / (hi - lo))) : null;
}

/** What to draw: the nearest whole levels and Order Blocks to the price, every sweep, the last breaks with those that answered one. */
export function shownStructure(
  found: { equals: readonly EqualLevel[]; breaks: readonly StructureBreak[]; blocks: readonly OrderBlock[]; h1: readonly Bar[] } & Pick<TrendContext, "d1" | "h4">,
  price: number,
): StructureModel {
  const { equals, blocks, h1, d1, h4 } = found;
  const near = <T,>(items: T[], at: (item: T) => number) => items.sort((a, b) => Math.abs(at(a) - price) - Math.abs(at(b) - price));
  const breaks = found.breaks.slice(-CFG.maxBreaks);
  for (const { edge, swept } of equals) {
    const t = swept?.bos ? swept.bos.at - M15 : null;
    if (t !== null && !breaks.some((b) => b.t === t)) breaks.push({ dir: edge === "low" ? 1 : -1, price: swept!.bos!.price, from: swept!.bos!.from, t });
  }
  return {
    equals: (["low", "high"] as const).flatMap((edge) => {
      const own = equals.filter((l) => l.edge === edge);
      return [...near(own.filter((l) => !l.swept), (l) => l.price).slice(0, CFG.maxPerEdge), ...own.filter((l) => l.swept)];
    }),
    breaks,
    blocks: (["low", "high"] as const).flatMap((edge) => near(blocks.filter((b) => b.edge === edge), (b) => (edge === "low" ? b.hi : b.lo)).slice(0, 1)),
    context: { d1, h4, place: placeInRange(h1, price) },
  };
}

export const equalLabel = ({ edge, price, swept }: Pick<EqualLevel, "edge" | "price" | "swept">): string =>
  `${edge === "low" ? "EQL" : "EQH"} ${plainPrice(price)}${swept ? ", снято" : ""}`;
export const breakLabel = ({ dir }: Pick<StructureBreak, "dir">): string => `BOS ${dir === 1 ? "▲" : "▼"}`;
export const blockLabel = ({ lo, hi }: Pick<OrderBlock, "lo" | "hi">): string => `Order Block 1ч ${plainPrice(lo)}–${plainPrice(hi)}`;

const arrow = (dir: Dir | null) => (dir === null ? "—" : dir === 1 ? "▲" : "▼");
function placeText(place: number): string {
  const pct = Math.round(place * 100);
  return pct === 50 ? "середина" : pct < 50 ? "discount" : "premium";
}

/** «D1 ▲ · 4ч ▼ · discount 32%». */
export const contextText = ({ d1, h4, place }: TrendContext): string =>
  [`D1 ${arrow(d1)}`, `4ч ${arrow(h4)}`, ...(place === null ? [] : [`${placeText(place)} ${Math.round(place * 100)}%`])].join(" · ");

/** The same next to a trade: «D1 за, 4ч против, вход в discount». */
export function tradeContextText({ d1, h4, place }: TrendContext, side: Side): string {
  const word = (dir: Dir | null) => (dir === null ? "не ясен" : (dir === 1) === (side === "long") ? "за" : "против");
  const where = place === null ? "диапазон 72 ч неизвестен" : placeText(place) === "середина" ? "вход в середине диапазона" : `вход в ${placeText(place)}`;
  return `D1 ${word(d1)}, 4ч ${word(h4)}, ${where}`;
}
