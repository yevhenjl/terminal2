import {
  HistogramSeries, LineSeries, LineType,
  type IChartApi, type ISeriesApi,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import type { Candle, OIPoint } from "@/lib/types";
import { buildOiSeries, formatCompact, type OiUnit } from "./oi-series";
import { buildVolumeView, type VolumeUnit } from "./volume-series";

const compactFormat = { type: "custom", formatter: formatCompact, minMove: 0.01 } as const;
const SMA_COLOR = "#f5a623";
const OI_COLOR = "#7c8cf8";

export interface VolumeReadout {
  /** Volume of the newest candle, in the shown unit. */
  value: number;
  /** SMA20 at the newest candle; null during the warm-up. */
  sma: number | null;
}

/**
 * The two lower panes of the chart (PRD §8): volume in pane 1, open interest in pane 2. They are series of
 * the same chart, so the shared time axis puts a bar and an OI point exactly under their candle, and the
 * separators between the panes can be dragged (lightweight-charts' own, on by default).
 */
export class ChartPanes {
  private readonly projection: ISeriesApi<"Histogram">;
  private readonly bars: ISeriesApi<"Histogram">;
  private readonly sma: ISeriesApi<"Line">;
  private readonly oi: ISeriesApi<"Line">;
  private hasTail = false;
  /** Bars on the volume series now; a change in their number (new candle, older page) means a full redraw. */
  private drawnBars = 0;
  private lastView: ReturnType<typeof buildVolumeView> | null = null;

  constructor(private readonly chart: IChartApi) {
    const quiet = { lastValueVisible: false, priceLineVisible: false } as const;
    // Added first, so the see-through tail is drawn behind the real bar
    this.projection = chart.addSeries(HistogramSeries, { ...quiet, priceFormat: compactFormat }, 1);
    this.bars = chart.addSeries(HistogramSeries, { ...quiet, priceFormat: compactFormat }, 1);
    this.sma = chart.addSeries(LineSeries, { ...quiet, color: SMA_COLOR, lineWidth: 1, priceFormat: compactFormat, crosshairMarkerVisible: false }, 1);
    this.oi = chart.addSeries(LineSeries, { priceLineVisible: false, color: OI_COLOR, lineWidth: 2, priceFormat: compactFormat }, 2);
    const { stretch } = DEFAULTS.chart.panes;
    chart.panes().forEach((pane, i) => pane.setStretchFactor(stretch[i] ?? 1));
  }

  /**
   * Draws volume for `candles`. `full` replaces the whole series (snapshot, older page, unit change);
   * otherwise only the newest bar is updated, which is what a live kline event or the projection's clock changes.
   */
  setVolume(candles: Candle[], opts: { unit: VolumeUnit; tfMs: number; nowMs: number; full: boolean }): void {
    if (candles.length === 0) {
      this.clearVolume();
      return;
    }
    const view = buildVolumeView(candles, opts);
    this.lastView = view;
    // A new candle also redraws: the bar that was forming may have been highlighted by its projection
    const full = opts.full || view.bars.length !== this.drawnBars;
    if (full) {
      this.bars.setData(view.bars);
      this.sma.setData(view.sma);
      this.drawnBars = view.bars.length;
    } else {
      this.bars.update(view.bars[view.bars.length - 1]);
      this.sma.update(view.sma[view.sma.length - 1]);
    }
    if (full) {
      // The tail may belong to a candle of another timeframe: lightweight-charts refuses an update older than its newest point
      this.projection.setData(view.projection ? [view.projection] : []);
      this.hasTail = view.projection !== null;
    } else if (view.projection) {
      this.projection.update(view.projection);
      this.hasTail = true;
    } else if (this.hasTail) {
      this.projection.setData([]); // the candle closed: the tail goes
      this.hasTail = false;
    }
  }

  clearVolume(): void {
    this.bars.setData([]);
    this.sma.setData([]);
    this.projection.setData([]);
    this.drawnBars = 0;
    this.hasTail = false;
    this.lastView = null;
  }

  /** Newest volume bar and its SMA20 as last drawn; null while nothing is drawn. */
  volumeReadout(): VolumeReadout | null {
    const bar = this.lastView?.bars.at(-1);
    const sma = this.lastView?.sma.at(-1);
    return bar ? { value: bar.value, sma: sma && "value" in sma ? sma.value : null } : null;
  }

  /**
   * Draws OI. Points older than the first candle are left out: they would stretch the shared time axis
   * to the left of the candles and shift everything the trader is looking at.
   */
  setOi(points: OIPoint[], candles: Candle[], opts: { unit: OiUnit; stepMs: number; stepped: boolean }): void {
    const first = candles[0]?.t;
    this.oi.applyOptions({ lineType: opts.stepped ? LineType.WithSteps : LineType.Simple });
    this.oi.setData(first === undefined ? [] : buildOiSeries(points.filter((p) => p.t >= first), opts.unit, opts.stepMs));
  }

  clearOi(): void {
    this.oi.setData([]);
  }

  /** Pane heights in pixels, top to bottom. */
  heights(): number[] {
    return this.chart.panes().map((p) => p.getHeight());
  }

  /** Top edge of every pane relative to `container`, for the legends laid over the panes. */
  tops(container: HTMLElement): number[] {
    const base = container.getBoundingClientRect().top;
    return this.chart.panes().map((p) => (p.getHTMLElement()?.getBoundingClientRect().top ?? base) - base);
  }
}

