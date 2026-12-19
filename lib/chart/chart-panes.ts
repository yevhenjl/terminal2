import {
  HistogramSeries, LineSeries, LineType,
  type IChartApi, type ISeriesApi, type LineData, type UTCTimestamp, type WhitespaceData,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import type { Candle, OIPoint } from "@/lib/types";
import { buildOiSeries, formatCompact, type OiUnit } from "./oi-series";
import type { CvdAnchor } from "@/lib/indicators/delta";
import {
  buildCvdLine, buildDeltaBars, buildVolumeView, type VolumeBar, type VolumeMode, type VolumeUnit,
} from "./volume-series";

const compactFormat = { type: "custom", formatter: formatCompact, minMove: 0.01 } as const;
const SMA_COLOR = "#f5a623";
const OI_COLOR = "#7c8cf8";
const CVD_COLOR = "#4fc3f7";

export interface VolumeReadout {
  mode: VolumeMode;
  /** Newest value of the mode: volume in the shown unit, delta or CVD in USDT. */
  value: number;
  /** SMA20 at the newest candle; null during the warm-up and outside the «Объём» mode. */
  sma: number | null;
}

export interface VolumeDrawOptions {
  unit: VolumeUnit;
  tfMs: number;
  nowMs: number;
  /** Replace the whole series rather than update the newest point. */
  full: boolean;
  /** «Объём» when absent. */
  mode?: VolumeMode;
  /** Start of CVD (mode «CVD» only); the first candle when absent. */
  cvdAnchor?: CvdAnchor;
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
  private readonly delta: ISeriesApi<"Histogram">;
  private readonly cvd: ISeriesApi<"Line">;
  private hasTail = false;
  /** Mode drawn now; switching clears the series of the previous one. */
  private drawnMode: VolumeMode | null = null;
  private readout: VolumeReadout | null = null;
  /** Bars on the volume series now; a change in their number (new candle, older page) means a full redraw. */
  private drawnBars = 0;

  constructor(private readonly chart: IChartApi) {
    const quiet = { lastValueVisible: false, priceLineVisible: false } as const;
    // Added first, so the see-through tail is drawn behind the real bar
    this.projection = chart.addSeries(HistogramSeries, { ...quiet, priceFormat: compactFormat }, 1);
    this.bars = chart.addSeries(HistogramSeries, { ...quiet, priceFormat: compactFormat }, 1);
    this.sma = chart.addSeries(LineSeries, { ...quiet, color: SMA_COLOR, lineWidth: 1, priceFormat: compactFormat, crosshairMarkerVisible: false }, 1);
    this.oi = chart.addSeries(LineSeries, { priceLineVisible: false, color: OI_COLOR, lineWidth: 2, priceFormat: compactFormat }, 2);
    // Delta and CVD modes of the volume pane (PRD §8): empty until their mode is picked
    this.delta = chart.addSeries(HistogramSeries, { ...quiet, priceFormat: compactFormat }, 1);
    this.cvd = chart.addSeries(LineSeries, { ...quiet, color: CVD_COLOR, lineWidth: 2, priceFormat: compactFormat }, 1);
    const { stretch } = DEFAULTS.chart.panes;
    chart.panes().forEach((pane, i) => pane.setStretchFactor(stretch[i] ?? 1));
  }

  /**
   * Draws the volume pane for `candles` in its mode (PRD §8). `full` replaces the whole series (snapshot, older
   * page, unit, mode or CVD anchor change); otherwise only the newest point is updated, which is what a live kline
   * event or the projection's clock changes.
   */
  setVolume(candles: Candle[], opts: VolumeDrawOptions): void {
    if (candles.length === 0) {
      this.clearVolume();
      return;
    }
    const mode = opts.mode ?? "volume";
    if (mode !== this.drawnMode) {
      this.clearVolume();
      this.drawnMode = mode;
    }
    // A new candle also redraws: the bar that was forming may have been highlighted by its projection
    const full = opts.full || candles.length !== this.drawnBars;
    this.drawnBars = candles.length;
    if (mode === "delta") {
      const bars = buildDeltaBars(candles);
      this.put(this.delta, bars, full);
      this.readout = { mode, value: bars[bars.length - 1].value, sma: null };
      return;
    }
    if (mode === "cvd") {
      const line = buildCvdLine(candles, opts.cvdAnchor ?? { from: 0 });
      this.put(this.cvd, line, full);
      const last = line[line.length - 1];
      this.readout = "value" in last ? { mode, value: last.value, sma: null } : null;
      return;
    }
    const view = buildVolumeView(candles, opts);
    this.put(this.bars, view.bars, full);
    this.put(this.sma, view.sma, full);
    const sma = view.sma[view.sma.length - 1];
    this.readout = { mode, value: view.bars[view.bars.length - 1].value, sma: "value" in sma ? sma.value : null };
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

  private put<T extends VolumeBar | LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>>(
    series: ISeriesApi<"Histogram"> | ISeriesApi<"Line">, data: T[], full: boolean,
  ): void {
    if (full) series.setData(data);
    else series.update(data[data.length - 1]);
  }

  clearVolume(): void {
    for (const s of [this.bars, this.sma, this.projection, this.delta, this.cvd]) s.setData([]);
    this.drawnBars = 0;
    this.hasTail = false;
    this.drawnMode = null;
    this.readout = null;
  }

  /** Newest value of the volume pane as last drawn (volume and its SMA20, delta or CVD); null while nothing is drawn. */
  volumeReadout(): VolumeReadout | null {
    return this.readout;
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

