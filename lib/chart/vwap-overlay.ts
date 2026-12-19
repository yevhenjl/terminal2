import { LineSeries, LineStyle, type IChartApi, type ISeriesApi, type LineData, type Time } from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import type { VwapPoint } from "@/lib/types";
import type { VwapLine } from "./vwap-model";

type Key = keyof Omit<VwapPoint, "t">;
const BAND_KEYS: [Key, Key, number][] = [["upper1", "lower1", 0], ["upper2", "lower2", 1], ["upper25", "lower25", 2]];

function withOpacity(hex: string, opacity: number): string {
  return `${hex}${Math.round(opacity * 255).toString(16).padStart(2, "0")}`;
}

/** One line series of the main pane that only sends what changed: usually just its last point. */
class Line {
  private drawn: LineData<Time>[] = [];
  constructor(readonly series: ISeriesApi<"Line">) {}

  set(data: LineData<Time>[]): void {
    const prev = this.drawn;
    this.drawn = data;
    const n = data.length;
    const sameHead = n > 0 && prev.length >= n - 1 && prev.length <= n && prev[0]?.time === data[0].time
      && data.slice(0, n - 1).every((d, i) => prev[i].time === d.time && prev[i].value === d.value);
    if (!sameHead) {
      this.series.setData(data);
      return;
    }
    const last = data[n - 1];
    const old = prev[n - 1];
    if (!old || old.time !== last.time || old.value !== last.value) this.series.update(last);
  }

  clear(): void {
    if (this.drawn.length > 0) this.series.setData([]);
    this.drawn = [];
  }
}

/**
 * The VWAP lines on the main pane (PRD §5): session VWAP with ±1σ / ±2σ / ±2.5σ bands and the anchored VWAP.
 * The bands do not take part in autoscale, so ±2.5σ never squashes the candles.
 */
export class VwapOverlay {
  private readonly session: Line;
  private readonly anchored: Line;
  private readonly bands: [Line, Line][];

  constructor(chart: IChartApi) {
    const { style } = DEFAULTS.vwap;
    const base = { priceLineVisible: false, lastValueVisible: true, title: "", lineWidth: 2 } as const;
    this.session = new Line(chart.addSeries(LineSeries, { ...base, color: style.session }, 0));
    this.anchored = new Line(chart.addSeries(LineSeries, { ...base, color: style.anchored }, 0));
    this.bands = BAND_KEYS.map(([, , i]) => {
      const opts = {
        color: withOpacity(style.session, style.bandOpacity[i]), lineWidth: 1, lineStyle: LineStyle.Dashed,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null,
      } as const;
      return [new Line(chart.addSeries(LineSeries, opts, 0)), new Line(chart.addSeries(LineSeries, opts, 0))];
    });
  }

  set(session: VwapLine, anchored: VwapLine, showBands: boolean): void {
    const pick = (line: VwapLine, key: Key) => line.map(({ t, point }) => ({ time: (t / 1000) as Time, value: point[key] }));
    this.session.set(pick(session, "vwap"));
    this.anchored.set(pick(anchored, "vwap"));
    BAND_KEYS.forEach(([up, down], i) => {
      const [u, d] = this.bands[i];
      if (showBands) { u.set(pick(session, up)); d.set(pick(session, down)); } else { u.clear(); d.clear(); }
    });
  }

  clear(): void {
    this.session.clear();
    this.anchored.clear();
    for (const [u, d] of this.bands) { u.clear(); d.clear(); }
  }
}
