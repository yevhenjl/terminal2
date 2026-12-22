import type {
  IChartApi, IPanePrimitive, IPanePrimitivePaneView, IPrimitivePaneRenderer, ISeriesApi, Logical, PaneAttachedParameter,
  SeriesType, Time,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import { brightness, heatColor, type HeatmapFrame } from "./heatmap";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];
type Cell = { x: number; w: number; y: number; h: number; side: "bid" | "ask"; usdt: number; shade: number };

const CFG = DEFAULTS.book.heatmap;
const SHADES = 48;

/** Precomputed `rgba()` per side and brightness step: no colour string is built while drawing. */
const PALETTE = {
  bid: Array.from({ length: SHADES + 1 }, (_, i) => heatColor("bid", i / SHADES)),
  ask: Array.from({ length: SHADES + 1 }, (_, i) => heatColor("ask", i / SHADES)),
};

/** `HH:MM` of a ms time in the browser's zone. */
export function formatHistoryStart(t: number): string {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const LABEL_PAD = 2;

/**
 * Left edge of the text «история с HH:MM»: at the start of the history, or further left when it would run under what
 * takes `inset` px at the right edge of the pane (the order book strip with its source switch, the period level labels).
 */
export function historyLabelX(historyX: number, textWidth: number, paneWidth: number, inset: number): number {
  return Math.max(LABEL_PAD, Math.min(historyX + LABEL_PAD, paneWidth - inset - textWidth - 2 * LABEL_PAD));
}

/**
 * The order book heatmap of PRD §6 as a pane primitive under the candles (`zOrder: 'bottom'`): for each visible candle
 * with history a column of bins of Δ_hm, coloured by the bin's average USDT over the candle, y from the series'
 * `priceToCoordinate` and x from the time scale, so zoom and scroll move it with the chart. It draws the last frame
 * it was given; frames come at most once a second.
 */
export class HeatmapPrimitive implements IPanePrimitive<Time> {
  private params: PaneAttachedParameter<Time> | null = null;
  private frame: HeatmapFrame | null = null;
  private frameId = 0;
  /** The last draw's rectangles with their shade, kept while the frame, the view and the pane size are the same. */
  private cache: { key: string; cells: Cell[]; historyX: number | null } | null = null;
  private shown = false;
  private labelInset = 0;
  /** Rectangles of the last draw and the edges of its «история с HH:MM», px (read by the e2e tests through the page). */
  drawn: { cells: number; label: { left: number; right: number } | null } = { cells: 0, label: null };
  private readonly views: readonly IPanePrimitivePaneView[];

  constructor(private readonly chart: IChartApi, private readonly series: ISeriesApi<SeriesType, Time>) {
    this.views = [{ zOrder: () => "bottom", renderer: () => (this.shown && this.frame ? { draw: (target) => this.draw(target) } : null) }];
  }

  attached(params: PaneAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
  }

  setFrame(frame: HeatmapFrame | null): void {
    this.frame = frame;
    this.frameId++;
    this.cache = null;
    if (!frame) this.drawn = { cells: 0, label: null };
    this.params?.requestUpdate();
  }

  setShown(shown: boolean): void {
    if (shown === this.shown) return;
    this.shown = shown;
    this.drawn = { cells: 0, label: null };
    this.params?.requestUpdate();
  }

  /** Width at the right edge of the pane the history label keeps clear of: the order book strip and the period level labels while shown. */
  setLabelInset(px: number): void {
    if (px === this.labelInset) return;
    this.labelInset = px;
    this.params?.requestUpdate();
  }

  paneViews(): readonly IPanePrimitivePaneView[] {
    return this.views;
  }

  /** What is on screen now: per candle its x, width and the bins' rectangles with their USDT. Read by `draw` and the tests. */
  layout(widthPx: number, heightPx: number): { cells: Cell[]; historyX: number | null } {
    const frame = this.frame;
    const cells: Cell[] = [];
    if (!frame || frame.step <= 0) return { cells, historyX: null };
    const scale = this.chart.timeScale();
    let historyX: number | null = null;
    for (const candle of frame.candles) {
      const center = scale.timeToCoordinate((candle.t / 1000) as Time);
      if (center === null) continue;
      const logical = scale.coordinateToLogical(center);
      const next = logical === null ? null : scale.logicalToCoordinate((logical + 1) as Logical);
      const w = next === null ? 6 : Math.max(1, next - center);
      const left = center - w / 2;
      if (left > widthPx || left + w < 0) continue;
      if (historyX === null) historyX = left;
      for (let k = 0; k < candle.bid.length; k++) {
        const bid = candle.bid[k];
        const ask = candle.ask[k];
        if (!(bid > 0) && !(ask > 0)) continue;
        const from = (candle.base + k) * frame.step;
        const yTop = this.series.priceToCoordinate(from + frame.step);
        const yBottom = this.series.priceToCoordinate(from);
        if (yTop === null || yBottom === null) continue;
        const y = Math.min(yTop, yBottom);
        const h = Math.max(1, Math.abs(yBottom - yTop));
        if (y > heightPx || y + h < 0) continue;
        if (bid > 0) cells.push({ x: left, w, y, h, side: "bid", usdt: bid, shade: 0 });
        if (ask > 0) cells.push({ x: left, w, y, h, side: "ask", usdt: ask, shade: 0 });
      }
    }
    if (cells.length === 0) return { cells, historyX };
    // PRD §6 «Цвет»: normalised to the 99th percentile of what is on screen, so a zoom into a quiet range still shows it;
    // the larger side last, so where both sides averaged into a bin the dominant one shows
    cells.sort((a, b) => a.usdt - b.usdt);
    const rank = (q: number) => cells[Math.min(cells.length - 1, Math.max(0, Math.ceil(q * cells.length) - 1))].usdt;
    const p99 = rank(CFG.percentile);
    const median = rank(0.5);
    for (const cell of cells) cell.shade = Math.round(brightness(cell.usdt, p99, median) * SHADES);
    return { cells, historyX };
  }

  /** The layout of the current view, recomputed only when the frame, the visible range, the price scale or the size moved. */
  private cachedLayout(widthPx: number, heightPx: number): { cells: Cell[]; historyX: number | null } {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const step = this.frame?.step ?? 0;
    const key = [
      this.frameId, range?.from, range?.to, this.series.priceToCoordinate(0), this.series.priceToCoordinate(step * 1000), widthPx, heightPx,
    ].join("|");
    if (this.cache?.key !== key) this.cache = { key, ...this.layout(widthPx, heightPx) };
    return this.cache;
  }

  private draw(target: Target): void {
    const frame = this.frame;
    if (!frame) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const { cells, historyX } = this.cachedLayout(mediaSize.width, mediaSize.height);
      this.drawn = { cells: cells.length, label: null };
      if (cells.length === 0) return;
      for (const cell of cells) {
        if (cell.shade <= 0) continue;
        ctx.fillStyle = PALETTE[cell.side][cell.shade];
        ctx.fillRect(cell.x, cell.y, cell.w, cell.h);
      }
      if (historyX !== null && frame.since !== null) {
        // «история с HH:MM» at the left edge of the history: the books have no past, there is nothing before it
        ctx.font = "10px sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        const text = `история с ${formatHistoryStart(frame.since)}`;
        const width = ctx.measureText(text).width;
        const x = historyLabelX(historyX, width, mediaSize.width, this.labelInset);
        ctx.fillStyle = "rgba(0,0,0,0.55)";
        ctx.fillRect(x - LABEL_PAD, 4, width + 2 * LABEL_PAD, 13);
        ctx.fillStyle = "#9aa0a6";
        ctx.fillText(text, x, 5);
        this.drawn.label = { left: x - LABEL_PAD, right: x + width + LABEL_PAD };
      }
    });
  }
}
