import { DEFAULTS } from "@/config/defaults";
import type { Candle } from "@/lib/types";

const CFG = DEFAULTS.levels.sloping;
const H4 = 14_400_000;

/** A Sloping Line of the 4h chart: falling highs (`high`) or rising lows (`low`). */
export interface SlopingLine {
  /** The same for as long as the line is known. */
  key: string;
  edge: "high" | "low";
  /** Its first pivot: open time of the 4h candle, ms, and the price. */
  t1: number;
  p1: number;
  /** Price a ms. */
  slope: number;
  /** ATR(4h) it was judged with. */
  atr: number;
  touches: number;
  /** Close time of the 4h candle that broke it; null while it is whole. */
  brokenAt: number | null;
  /** Broken, and the price has clearly left it since: coming near again is a return. */
  left: boolean;
}

export const linePrice = ({ t1, p1, slope }: Pick<SlopingLine, "t1" | "p1" | "slope">, t: number): number => p1 + slope * (t - t1);

export interface FoundSloping { whole: SlopingLine[]; broken: SlopingLine[] }

/** +1: the break goes up through falling highs; −1: down through rising lows. */
const dirOf = (edge: SlopingLine["edge"]) => (edge === "high" ? 1 : -1);

/** Mean true range of the `atrPeriod` candles up to `n`. */
export function atrAt(candles: readonly Candle[], n: number): number {
  let sum = 0;
  for (let k = n - CFG.atrPeriod + 1; k <= n; k++) sum += Math.max(candles[k].h, candles[k - 1].c) - Math.min(candles[k].l, candles[k - 1].c);
  return sum / CFG.atrPeriod;
}

/** Indices of the candles whose high (low) stands out from `pivotK` neighbours on each side. */
function pivots(candles: readonly Candle[], edge: SlopingLine["edge"]): number[] {
  const of = (k: number) => (edge === "high" ? candles[k].h : -candles[k].l);
  const out: number[] = [];
  for (let k = CFG.pivotK; k < candles.length - CFG.pivotK; k++) {
    let stands = true;
    for (let z = 1; z <= CFG.pivotK && stands; z++) stands = of(k - z) < of(k) && of(k + z) <= of(k);
    if (stands) out.push(k);
  }
  return out;
}

/** Every line through the pivots known at candle `n` that no close up to `n` went beyond; the most touched first, then the longest. */
function linesAt(candles: readonly Candle[], all: readonly number[], edge: SlopingLine["edge"], n: number): SlopingLine[] {
  const d = dirOf(edge);
  const atr = atrAt(candles, n);
  const known = all.filter((k) => k >= n - CFG.lookBars && k + CFG.pivotK <= n);
  const tip = (k: number) => (edge === "high" ? candles[k].h : candles[k].l);
  const out: SlopingLine[] = [];
  for (const [i, a] of known.entries()) {
    for (const b of known.slice(i + 1)) {
      if (b - a < CFG.minSpanBars) continue;
      const line = { t1: candles[a].t, p1: tip(a), slope: (tip(b) - tip(a)) / (candles[b].t - candles[a].t) };
      if (d * (linePrice(line, candles[n].t) - line.p1) > -CFG.slopeAtr * atr) continue;
      let whole = true;
      for (let k = a + 1; k <= n && whole; k++) whole = d * (candles[k].c - linePrice(line, candles[k].t)) <= CFG.crossAtr * atr;
      if (!whole) continue;
      let touches = 0;
      let last = -Infinity;
      for (const k of known) {
        if (k < a || k - last < CFG.touchGapBars || Math.abs(tip(k) - linePrice(line, candles[k].t)) > CFG.touchAtr * atr) continue;
        touches++;
        last = k;
      }
      if (touches >= CFG.minTouches) out.push({ ...line, key: `${edge}:${candles[a].t}:${candles[b].t}`, edge, atr, touches, brokenAt: null, left: false });
    }
  }
  return out.sort((x, y) => y.touches - x.touches || x.t1 - y.t1);
}

const near = (a: SlopingLine, b: SlopingLine, t: number) => Math.abs(linePrice(a, t) - linePrice(b, t)) < CFG.sameAtr * b.atr;

/**
 * The Sloping Lines of closed 4h candles, by the rules they were tested with (`.scratch/signal-quality/spec.md`, item 4).
 * One broken line an edge, the last one, while it stands: no close back through it and 48 hours not over.
 */
export function findSloping(candles: readonly Candle[]): FoundSloping {
  const found: FoundSloping = { whole: [], broken: [] };
  const last = candles.length - 1;
  if (last < CFG.atrPeriod + CFG.brokenBars) return found;
  for (const edge of ["high", "low"] as const) {
    const d = dirOf(edge);
    const all = pivots(candles, edge);
    for (const line of linesAt(candles, all, edge, last)) {
      if (!found.whole.some((l) => l.edge === edge && near(l, line, candles[last].t))) found.whole.push(line);
    }
    let broken: SlopingLine | null = null;
    for (let n = last - CFG.brokenBars + 1; n <= last; n++) {
      const { t, o, c } = candles[n];
      if (broken && d * (c - linePrice(broken, t)) < -CFG.failAtr * broken.atr) broken = null;
      if (d * (c - o) <= 0) continue;
      const line = linesAt(candles, all, edge, n - 1).find((l) => d * (c - linePrice(l, t)) > CFG.breakAtr * l.atr);
      // a line beside the one that has just broken is not another one
      if (line && !(broken && near(broken, line, t))) broken = { ...line, key: `${line.key}:${t}`, brokenAt: t + H4 };
    }
    if (broken) found.broken.push(broken);
  }
  return found;
}

/** What to draw: every broken line, and the whole ones nearest to the price. `candles`: with the forming one. */
export function shownSloping({ whole, broken }: FoundSloping, candles: readonly Candle[], price: number): SlopingLine[] {
  const now = candles.at(-1)?.t ?? 0;
  const dist = (l: SlopingLine) => Math.abs(linePrice(l, now) - price);
  const left = (line: SlopingLine) => candles.some(({ t, h, l, c }) => {
    const d = dirOf(line.edge);
    // of the candle that broke it only the close comes after the break
    const beyond = t + H4 === line.brokenAt ? c : t >= line.brokenAt! ? (d > 0 ? h : l) : null;
    return beyond !== null && d * (beyond - linePrice(line, t)) >= CFG.leaveAtr * line.atr;
  });
  return [
    ...broken.map((line) => ({ ...line, left: left(line) })),
    ...(["high", "low"] as const).flatMap((edge) => whole.filter((l) => l.edge === edge).sort((a, b) => dist(a) - dist(b)).slice(0, CFG.maxPerEdge)),
  ];
}

/** «3 касания», «5 касаний». */
export function touchesText(n: number): string {
  const form = new Intl.PluralRules("ru").select(n);
  return `${n} ${form === "one" ? "касание" : form === "few" ? "касания" : "касаний"}`;
}

export const slopingLabel = ({ touches, brokenAt }: Pick<SlopingLine, "touches" | "brokenAt">): string =>
  `4ч наклонная, ${touchesText(touches)}${brokenAt === null ? "" : ", пробита"}`;
