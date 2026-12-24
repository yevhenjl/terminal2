import { DEFAULTS } from "@/config/defaults";
import type { BookBin, BookSource } from "@/lib/types";
import { aggregateBooks, binIndex, binStep, type Aggregated, type BookInput } from "./bins";
import type { BinanceBookEngine } from "./binance-engine";
import type { BookStatus, BookView, BybitBookEngine } from "./book-engine";
import { HeatmapRecorder, type HeatmapFrame } from "./heatmap";
import { PullHistory } from "./pull-history";
import { PullWatch, type LevelPart, type PullContext, type VanishedWall } from "./pull-watch";
import { findWalls, imbalance, WallTracker, type PulledWall, type Wall, type WallSide } from "./walls";

export type BookExchange = "bybit" | "binance";

export interface BookOptions {
  /** The trader's choice in the strip header (setting `bookSource`). */
  source: BookSource;
  /** Setting «Показывать RPI»: the Binance RPI layer. */
  rpi: boolean;
}

export interface BookFrame extends Aggregated {
  symbol: string;
  /** `live` when every book of the source is live; otherwise the state of the first one that is not. */
  status: BookStatus;
  /** What the strip shows: `sum` falls back to Binance for a symbol that is not on Bybit (PRD §6). */
  source: BookSource;
  /** Each book of the source with its own state; the bins hold only the live ones. */
  exchanges: { exchange: BookExchange; status: BookStatus }[];
  step: number;
  /** Per exchange, the snapshot's lowest bid and highest ask in chart units: past them that book is unknown (dashed). */
  coverage: { exchange: BookExchange; bid: number | null; ask: number | null }[];
  /** True when the bins carry the RPI layer. */
  rpi: boolean;
  /** Exchange time of the newest book, ms; 0 before the first snapshot. */
  ts: number;
  /** Mid of the source (best bid and best ask over its live books), chart units; null without both. */
  mid: number | null;
  /** Walls (PRD §6 «Поиск плотностей») within ±3% of mid, visible or not, confirmed or still «новая». */
  walls: Wall[];
  /** Walls pulled in the last few seconds («снята»). */
  pulled: PulledWall[];
  /** Walls that left the book without price at their level, for the Hint H07. */
  vanished: VanishedWall[];
  /**
   * «Дисбаланс стакана» per band of `book.imbalance.bandsPct`: null without a mid or orders. `partial` when the band
   * reaches past the coverage of every book of the source (Binance alone: its 1000 levels end near ±0.3% on BTC).
   */
  imbalance: { pct: number; value: number | null; partial: boolean }[];
}

/**
 * The Book Source of PRD §6 over the two exchange engines: Bybit, Binance or «Сумма» (both summed in USDT per bin).
 * Only the engines the source needs are open. `sum` is the default; while Bybit says the symbol is absent there,
 * the strip shows Binance alone.
 */
export class OrderBook {
  private symbol = "";
  private options: BookOptions = { source: DEFAULTS.book.source, rpi: false };
  private readonly walls = new WallTracker();
  private readonly pulls = new PullWatch();
  /** The same for the count of Pulls, which does not wait for a Wall to be confirmed. */
  private readonly quickPulls = new PullWatch((wall) => wall.ageSec >= DEFAULTS.book.wall.repeat.minAgeSec);
  /** Kept while a book resyncs: what was pulled before stays true. It starts over with the symbol or the source. */
  private readonly pullHistory = new PullHistory();
  /** The exchanges whose books fed the last frame: when that set changes the Walls start over (no false «снята»). */
  private wallInputs = "";
  /** Newest book time seen and the clock when it moved: on a quiet book the Walls' time still runs. */
  private lastTs = { ts: 0, at: 0 };
  /** The heatmap of this symbol and source (PRD §6); its history starts over with either. */
  private readonly heat = new HeatmapRecorder();
  private heatKey = "";
  private tickSize: string | null = null;

  constructor(
    private readonly bybit: BybitBookEngine,
    private readonly binance: BinanceBookEngine,
    /** Wall clock, ms (tests pin it). */
    private readonly clock: () => number = Date.now,
  ) {}

  open(symbol: string, options: BookOptions = this.options): void {
    if (symbol !== this.symbol) {
      this.resetWalls();
      this.pullHistory.reset();
      this.heat.reset();
      this.tickSize = null;
      this.bybit.close();
      this.binance.close();
    }
    this.symbol = symbol;
    this.configure(options);
  }

  configure(options: BookOptions): void {
    // another set of books: the Walls of the previous one are not these
    if (options.source !== this.options.source) {
      this.resetWalls();
      this.pullHistory.reset();
    }
    this.options = options;
    if (!this.symbol) return;
    const { source } = options;
    this.binance.setRpi(options.rpi);
    if (source === "bybit") this.binance.close();
    else this.binance.open(this.symbol);
    if (source === "binance") this.bybit.close();
    else this.bybit.open(this.symbol);
  }

  /** PRD §15: back from a hidden tab, every open book is rebuilt from a fresh snapshot. */
  rebuild(): void {
    if (!this.symbol) return;
    if (this.options.source !== "binance") this.bybit.rebuild();
    if (this.options.source !== "bybit") this.binance.rebuild();
  }

  close(): void {
    this.symbol = "";
    this.resetWalls();
    this.pullHistory.reset();
    this.heat.reset();
    this.heatKey = "";
    this.tickSize = null;
    this.bybit.close();
    this.binance.close();
  }

  private resetWalls(): void {
    this.walls.reset();
    this.pulls.reset();
    this.quickPulls.reset();
  }

  /** Status of the book the strip shows (for the status messages between frames). */
  status(): BookStatus {
    return combined(this.exchanges().map((e) => e.status));
  }

  /** The source the strip shows now. */
  effectiveSource(): BookSource {
    const { source } = this.options;
    return source === "sum" && this.bybit.status() === "absent" ? "binance" : source;
  }

  private exchanges(): { exchange: BookExchange; status: BookStatus }[] {
    const source = this.effectiveSource();
    const list: { exchange: BookExchange; status: BookStatus }[] = [];
    if (source !== "binance") list.push({ exchange: "bybit", status: this.bybit.status() });
    if (source !== "bybit") list.push({ exchange: "binance", status: this.binance.status() });
    return list;
  }

  /**
   * One heatmap column (PRD §6), called once a second: taken only while every book of the source is live (a «Сумма»
   * with one book resyncing would read as a sudden drop of liquidity) and once the chart's tickSize is known.
   */
  sampleHeatmap(now: number): void {
    if (!this.symbol || !this.tickSize) return;
    const key = `${this.symbol}|${this.effectiveSource()}`;
    if (key !== this.heatKey) {
      this.heatKey = key;
      this.heat.reset();
    }
    if (this.status() !== "live") return;
    const { inputs, coverage } = this.liveInputs();
    const widest = (side: "bid" | "ask") => {
      const edges = coverage.map((c) => c[side]).filter((v): v is number => v !== null);
      return edges.length === 0 ? null : side === "bid" ? Math.min(...edges) : Math.max(...edges);
    };
    this.heat.sample(now, inputs, midOf(inputs), { bid: widest("bid"), ask: widest("ask") }, this.tickSize);
  }

  /** The chart symbol's tickSize (it fixes Δ_hm at the first column of the heatmap). */
  setTickSize(tickSize: string): void {
    this.tickSize = tickSize;
  }

  /** The heatmap's candle averages from `fromT` (ms) on; `tickSize` is the chart symbol's (it fixes Δ_hm at the first column). */
  heatmap(request: { tfMs: number; offsetMs: number; fromT: number; tickSize: string }): HeatmapFrame {
    this.tickSize = request.tickSize;
    return this.heat.frame(this.symbol, request.tfMs, request.offsetMs, request.fromT);
  }

  /** The live books of the source as bin inputs, with their coverage edges and newest time. */
  private liveInputs(): { inputs: BookInput[]; coverage: BookFrame["coverage"]; fed: BookExchange[]; ts: number; rpi: boolean } {
    const inputs: BookInput[] = [];
    const coverage: BookFrame["coverage"] = [];
    let ts = 0;
    let rpi = false;
    const fed: BookExchange[] = [];
    for (const { exchange } of this.exchanges()) {
      if (exchange === "bybit") {
        const live = this.bybit.liveBook();
        if (!live) continue;
        inputs.push({ sides: live.book, priceDiv: live.priceDiv });
        fed.push(exchange);
        const cov = live.book.coverageBounds();
        coverage.push({ exchange, bid: cov.bid === null ? null : cov.bid / live.priceDiv, ask: cov.ask === null ? null : cov.ask / live.priceDiv });
        ts = Math.max(ts, live.book.ts());
      } else {
        const book = this.binance.book("depth");
        if (!book) continue;
        const cov = book.coverageBounds();
        const rpiBook = this.options.rpi ? this.binance.book("rpi") : null;
        rpi ||= rpiBook !== null;
        fed.push(exchange);
        // the diff stream also moves levels past the 1000 of the snapshot: alone they would read as a sparse book there
        inputs.push({ sides: book, priceDiv: 1, clip: cov, ...(rpiBook && { rpi: { sides: rpiBook, clip: rpiBook.coverageBounds() } }) });
        coverage.push({ exchange, bid: cov.bid, ask: cov.ask });
        ts = Math.max(ts, book.ts());
      }
    }
    return { inputs, coverage, fed, ts, rpi };
  }

  frame(view: BookView): BookFrame {
    const step = binStep(view.from, view.to, view.heightPx, DEFAULTS.book.strip.binPx, view.tickSize);
    const source = this.effectiveSource();
    const exchanges = this.exchanges();
    const { inputs, coverage, fed, ts, rpi } = this.liveInputs();
    const mid = midOf(inputs);
    // the Walls are looked for within ±3% of mid whatever the zoom: the bins are summed over the view and that window
    // together, with the view's step
    const range = DEFAULTS.book.rangePct / 100;
    const wide = mid === null
      ? { from: view.from, to: view.to }
      : { from: Math.min(view.from, mid * (1 - range)), to: Math.max(view.to, mid * (1 + range)) };
    const all = aggregateBooks(inputs, { ...wide, step });
    const lo = binIndex(Math.min(view.from, view.to), step);
    const hi = binIndex(Math.max(view.from, view.to), step);
    const bins = all.bins.filter((b) => {
      const i = binIndex((b.from + b.to) / 2, step);
      return i >= lo && i <= hi;
    });
    const maxUsdt = bins.reduce((m, b) => Math.max(m, b.bidUsdt, b.askUsdt), 0);
    let walls: Wall[] = [];
    let pulled: PulledWall[] = [];
    let vanished: VanishedWall[] = [];
    // a book of «Сумма» that resyncs, or the fall-back to Binance, changes what the bins hold: a Wall that was mostly
    // the other book's would read as pulled
    const inputsKey = `${source}|${fed.join(",")}`;
    if (inputsKey !== this.wallInputs) {
      this.wallInputs = inputsKey;
      this.resetWalls();
    }
    if (ts !== this.lastTs.ts) this.lastTs = { ts, at: this.clock() };
    // book time, run on by the clock while no book moves (a quiet symbol still confirms its Walls and clears «снята»)
    const now = ts + Math.max(0, this.clock() - this.lastTs.at);
    if (mid === null || inputs.length === 0) {
      this.resetWalls();
    } else {
      // the window of rule 1 stops where no book of the source knows anything more; the stats keep to where all do
      const edge = (side: "bid" | "ask", widest: boolean) => {
        let bound: number | null = null;
        for (const c of coverage) {
          const v = c[side];
          if (v === null) continue;
          const farther = side === "bid" ? v < (bound ?? Infinity) : v > (bound ?? -Infinity);
          if (bound === null || farther === widest) bound = v;
        }
        return bound;
      };
      const candidates = findWalls({
        bins: all.bins, mid,
        coverage: { bid: edge("bid", true), ask: edge("ask", true) },
        common: coverage.length > 1 ? { bid: edge("bid", false), ask: edge("ask", false) } : undefined,
      });
      ({ walls, pulled } = this.walls.update(candidates, {
        now, mid, atr: view.atr, qvPerMin: view.qvPerMin, sideUsdt: (side, from, to) => sideUsdt(inputs, side, from - step * 1e-7, to - step * 1e-7),
      }));
      let byBin: Map<number, BookBin> | null = null;
      const pullContext: PullContext = {
        now, step,
        usdt: (side, bin) => {
          byBin ??= new Map(all.bins.map((b) => [binIndex((b.from + b.to) / 2, step), b]));
          const found = byBin.get(bin);
          return found ? (side === "bid" ? found.bidUsdt : found.askUsdt) : 0;
        },
        parts: (side, wanted) => levelParts(inputs, coverage, side, step, wanted),
      };
      vanished = this.pulls.update(walls, pullContext);
      this.pullHistory.add(this.quickPulls.update(walls, pullContext), now);
      for (const wall of walls) wall.pulls = this.pullHistory.count(wall);
      for (const bin of bins) {
        const wall = walls.find((w) => w.from === bin.from && w.to === bin.to);
        if (!wall) continue;
        bin.isWall = true;
        bin.wallAgeSec = wall.ageSec;
        if (wall.absorbSec !== null) bin.absorbSec = wall.absorbSec;
      }
    }
    const bands = DEFAULTS.book.imbalance.bandsPct.map((pct) => {
      if (mid === null) return { pct, value: null, partial: false };
      const lowEdge = mid * (1 - pct / 100);
      const highEdge = mid * (1 + pct / 100);
      const b = sideUsdt(inputs, "bid", lowEdge, Infinity);
      const a = sideUsdt(inputs, "ask", -Infinity, highEdge, true);
      // in «Сумма» Bybit's 10 000 levels cover what Binance's 1000 do not: approximate only when no book covers the band
      const partial = coverage.length > 0 && coverage.every((c) => (c.bid !== null && c.bid > lowEdge) || (c.ask !== null && c.ask < highEdge));
      return { pct, value: imbalance(b, a), partial };
    });
    return {
      symbol: this.symbol, status: combined(exchanges.map((e) => e.status)), source, exchanges, step, bins, maxUsdt, coverage, rpi, ts,
      mid, walls, pulled, vanished, imbalance: bands,
    };
  }
}

/** `live` when all are; else the first that is not (an empty list is `idle`). */
function combined(statuses: BookStatus[]): BookStatus {
  return statuses.find((s) => s !== "live") ?? (statuses.length > 0 ? "live" : "idle");
}

const inside = (price: number, isBid: boolean, clip?: { bid: number | null; ask: number | null }) =>
  !clip || (isBid ? clip.bid === null || price >= clip.bid : clip.ask === null || price <= clip.ask);

/** Best bid and best ask over the books (chart units, inside each book's clip); their middle, or null without both. */
function midOf(inputs: readonly BookInput[]): number | null {
  let bid = -Infinity;
  let ask = Infinity;
  for (const input of inputs) {
    for (const p of input.sides.bids.keys()) if (p / input.priceDiv > bid && inside(p, true, input.clip)) bid = p / input.priceDiv;
    for (const p of input.sides.asks.keys()) if (p / input.priceDiv < ask && inside(p, false, input.clip)) ask = p / input.priceDiv;
  }
  return Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : null;
}

/** Each live book at the bins `wanted` of `side`: one pass over its levels, whatever the number of bins. `coverage` goes with `inputs`. */
function levelParts(
  inputs: readonly BookInput[], coverage: BookFrame["coverage"], side: WallSide, step: number, wanted: ReadonlySet<number>,
): (bin: number) => LevelPart[] {
  const isBid = side === "bid";
  const books = inputs.map((input, i) => {
    const held = new Set<number>();
    let bestBin: number | null = null;
    for (const p of (isBid ? input.sides.bids : input.sides.asks).keys()) {
      if (!inside(p, isBid, input.clip)) continue;
      const bin = binIndex(p / input.priceDiv, step);
      if (bestBin === null || (isBid ? bin > bestBin : bin < bestBin)) bestBin = bin;
      if (wanted.has(bin)) held.add(bin);
    }
    const { exchange, bid, ask } = coverage[i];
    // the bin of the edge itself is known only in part
    const known = (bin: number) => (isBid ? bid === null || bin > binIndex(bid, step) : ask === null || bin < binIndex(ask, step));
    return { exchange, held, bestBin, known };
  });
  return (bin) => books.map(({ exchange, held, bestBin, known }) => ({ exchange, holds: held.has(bin), bestBin, known: known(bin) }));
}

/**
 * USDT the books hold on `side` with chart price in [from, to) (or [from, to] with `closed`), inside each book's clip;
 * the RPI layer is not counted (it is not resting liquidity a market order can count on).
 */
function sideUsdt(inputs: readonly BookInput[], side: WallSide, from: number, to: number, closed = false): number {
  let sum = 0;
  for (const input of inputs) {
    const levels = side === "bid" ? input.sides.bids : input.sides.asks;
    for (const [p, q] of levels) {
      const price = p / input.priceDiv;
      if (price < from || price > to || (!closed && price === to)) continue;
      if (!inside(p, side === "bid", input.clip)) continue;
      sum += p * q;
    }
  }
  return sum;
}
