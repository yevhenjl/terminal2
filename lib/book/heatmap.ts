import { DEFAULTS } from "@/config/defaults";
import { aggregateBooks, binIndex, type BookInput } from "./bins";

const CFG = DEFAULTS.book.heatmap;

/**
 * Bin step Δ_hm of the heatmap (PRD §6 «Тепловая карта стакана во времени»): `stepPct` of the price when the symbol
 * was opened, rounded to a whole number of ticks (at least one), so it does not change with the zoom.
 */
export function heatmapStep(price: number, tickSize: string, stepPct: number = CFG.stepPct): number {
  const tick = Number(tickSize);
  const ticks = Math.max(1, Math.round((price * stepPct) / 100 / tick));
  const dot = tickSize.indexOf(".");
  return Number((ticks * tick).toFixed(dot < 0 ? 0 : tickSize.length - dot - 1));
}

/**
 * The heatmap's ring buffer: one column a second, `columns` (3600 = 60 min) of them, each `bins` bins of Δ_hm around
 * that second's mid. One `Float32Array` holds them all (3600 × 120 × 4 B ≈ 1.7 MB): a bin's USDT is signed, + for bids
 * and − for asks (the bin around the price holds both; its larger side is kept), NaN past the books' coverage, where
 * nothing is known. `bases` keeps each column's absolute bin index of row 0, so the price may wander off the mid of
 * the first column without losing anything.
 */
export class HeatmapBuffer {
  readonly values: Float32Array;
  readonly times: Float64Array;
  readonly bases: Int32Array;
  private head = 0;
  private size = 0;

  constructor(readonly columns: number = CFG.columns, readonly bins: number = CFG.bins) {
    this.values = new Float32Array(columns * bins);
    this.times = new Float64Array(columns);
    this.bases = new Int32Array(columns);
  }

  /** Columns held now. */
  count(): number {
    return this.size;
  }

  /** Bytes the buffer holds. */
  byteLength(): number {
    return this.values.byteLength + this.times.byteLength + this.bases.byteLength;
  }

  clear(): void {
    this.head = 0;
    this.size = 0;
  }

  /** Adds a column (`row` of `bins` values) taken at `t` (ms); the oldest goes once the buffer is full. */
  push(t: number, base: number, row: ArrayLike<number>): void {
    const i = this.head;
    if (row.length !== this.bins) throw new Error(`a heatmap column has ${this.bins} bins, got ${row.length}`);
    this.values.set(row, i * this.bins);
    this.times[i] = t;
    this.bases[i] = base;
    this.head = (i + 1) % this.columns;
    this.size = Math.min(this.size + 1, this.columns);
  }

  /** Time of the oldest column, ms, or null when empty. */
  firstTime(): number | null {
    return this.size === 0 ? null : this.times[this.slot(0)];
  }

  /** Calls `fn` for every column, oldest first. */
  forEach(fn: (t: number, base: number, offset: number) => void): void {
    for (let k = 0; k < this.size; k++) {
      const i = this.slot(k);
      fn(this.times[i], this.bases[i], i * this.bins);
    }
  }

  private slot(k: number): number {
    return (this.head - this.size + k + this.columns) % this.columns;
  }
}

/**
 * One column of the heatmap: the books summed into bins of `step` over `bins` bins centred on mid's bin, + bids and −
 * asks (the larger side where a bin holds both), NaN for a bin past the widest coverage of the books on its side.
 */
export function sampleColumn(
  inputs: BookInput[], mid: number, step: number, coverage: { bid: number | null; ask: number | null }, bins: number = CFG.bins,
): { base: number; row: Float32Array } {
  const base = binIndex(mid, step) - Math.floor(bins / 2);
  const row = new Float32Array(bins);
  const { bins: sums } = aggregateBooks(inputs, { from: base * step, to: (base + bins) * step - step / 2, step });
  for (const bin of sums) {
    const k = binIndex((bin.from + bin.to) / 2, step) - base;
    if (k < 0 || k >= bins) continue;
    row[k] = bin.bidUsdt >= bin.askUsdt ? bin.bidUsdt : -bin.askUsdt;
  }
  // past the farthest level any book of the source knows, an empty bin means «unknown», not «no orders»
  for (let k = 0; k < bins; k++) {
    const from = (base + k) * step;
    const to = from + step;
    const belowBids = coverage.bid !== null && to <= coverage.bid;
    const aboveAsks = coverage.ask !== null && from > coverage.ask;
    if (row[k] === 0 && (belowBids || aboveAsks)) row[k] = NaN;
  }
  return { base, row };
}

/** Per-bin average of one candle (PRD §6 «Агрегация под свечи»): bins `base … base + bid.length − 1`, NaN where unknown. */
export interface HeatmapCandle {
  /** Open time of the candle, ms (exchange clock). */
  t: number;
  /** Absolute bin index of the first entry (price = index × step). */
  base: number;
  /** Average USDT of the bids / asks in the bin over the candle's seconds that knew it. */
  bid: Float32Array;
  ask: Float32Array;
  /** Seconds (columns) behind the averages. */
  samples: number;
}

/**
 * Averages the columns of each candle of `tfMs` (PRD §6: 5m = 300 snapshots): a bin's value is the mean over the
 * columns of the candle that covered it and knew it, bids and asks apart. `offsetMs` turns the columns' time (the
 * browser's clock) into the exchange's, which the candles use.
 */
export function candleAverages(buffer: HeatmapBuffer, tfMs: number, offsetMs = 0): HeatmapCandle[] {
  type Group = { t: number; cols: { base: number; offset: number }[]; lo: number; hi: number };
  const groups: Group[] = [];
  const bins = buffer.bins;
  buffer.forEach((time, base, offset) => {
    const t = Math.floor((time + offsetMs) / tfMs) * tfMs;
    let g = groups.at(-1);
    if (!g || g.t !== t) groups.push((g = { t, cols: [], lo: base, hi: base + bins }));
    g.cols.push({ base, offset });
    g.lo = Math.min(g.lo, base);
    g.hi = Math.max(g.hi, base + bins);
  });
  const values = buffer.values;
  return groups.map(({ t, cols, lo, hi }) => {
    const n = hi - lo;
    const bidSum = new Float64Array(n);
    const askSum = new Float64Array(n);
    const known = new Uint16Array(n);
    for (const { base, offset } of cols) {
      const shift = base - lo;
      for (let k = 0; k < bins; k++) {
        const v = values[offset + k];
        if (Number.isNaN(v)) continue;
        known[shift + k]++;
        if (v > 0) bidSum[shift + k] += v;
        else if (v < 0) askSum[shift + k] -= v;
      }
    }
    const bid = new Float32Array(n);
    const ask = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      bid[k] = known[k] ? bidSum[k] / known[k] : NaN;
      ask[k] = known[k] ? askSum[k] / known[k] : NaN;
    }
    return { t, base: lo, bid, ask, samples: cols.length };
  });
}

/** `q`-quantile (0…1) of the positive values, by the nearest rank; 0 when there are none. */
export function quantile(values: number[], q: number): number {
  const positive = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (positive.length === 0) return 0;
  return positive[Math.min(positive.length - 1, Math.max(0, Math.ceil(q * positive.length) - 1))];
}

/**
 * Brightness 0…1 of a bin (PRD §6 «Цвет»): `ln(1 + v/m) / ln(1 + p99/m)`, the log of the bin's sum normalised to the
 * 99th percentile `p99` of the visible area, `m` its median (the log's unit, so a typical bin is dim and the top 1%
 * full). Capped at 1.
 */
export function brightness(usdt: number, p99: number, median: number): number {
  if (!(usdt > 0) || !(p99 > 0)) return 0;
  const m = median > 0 ? median : p99;
  return Math.min(1, Math.log1p(usdt / m) / Math.log1p(p99 / m));
}

/** `rgba()` of a bin: blue → green for bids, yellow → red for asks as the brightness grows, opacity ≤ `maxAlpha`. */
export function heatColor(side: "bid" | "ask", b: number, maxAlpha: number = CFG.maxAlpha): string {
  const [from, to] = side === "bid" ? CFG.colors.bid : CFG.colors.ask;
  const x = Math.min(1, Math.max(0, b));
  const mix = (i: number) => Math.round(from[i] + (to[i] - from[i]) * x);
  return `rgba(${mix(0)},${mix(1)},${mix(2)},${Number((maxAlpha * x).toFixed(3))})`;
}

/** What the page gets: the averages of the candles from `fromT` on, the step and the start of the history. */
export interface HeatmapFrame {
  symbol: string;
  /** The timeframe the candles are bucketed by, ms. */
  tfMs: number;
  step: number;
  /** Exchange time of the oldest column, ms: «история с HH:MM»; null before the first one. */
  since: number | null;
  /** Columns held. */
  columns: number;
  candles: HeatmapCandle[];
}

/**
 * The heatmap of one symbol and Book Source (PRD §6): a column a second while the books are live, Δ_hm fixed at the
 * first one. The owner resets it on another symbol or source: their history is not this one's.
 */
export class HeatmapRecorder {
  readonly buffer: HeatmapBuffer;
  private stepValue: number | null = null;

  constructor(columns: number = CFG.columns, bins: number = CFG.bins) {
    this.buffer = new HeatmapBuffer(columns, bins);
  }

  step(): number | null {
    return this.stepValue;
  }

  reset(): void {
    this.buffer.clear();
    this.stepValue = null;
  }

  /** Takes the column of second `t` (ms) from the books, or skips it when there is no mid. */
  sample(t: number, inputs: BookInput[], mid: number | null, coverage: { bid: number | null; ask: number | null }, tickSize: string): void {
    if (mid === null || inputs.length === 0) return;
    this.stepValue ??= heatmapStep(mid, tickSize);
    const { base, row } = sampleColumn(inputs, mid, this.stepValue, coverage, this.buffer.bins);
    this.buffer.push(t, base, row);
  }

  frame(symbol: string, tfMs: number, offsetMs: number, fromT = -Infinity): HeatmapFrame {
    const first = this.buffer.firstTime();
    return {
      symbol, tfMs, step: this.stepValue ?? 0, since: first === null ? null : first + offsetMs, columns: this.buffer.count(),
      candles: this.stepValue === null ? [] : candleAverages(this.buffer, tfMs, offsetMs).filter((c) => c.t + tfMs > fromT),
    };
  }
}
