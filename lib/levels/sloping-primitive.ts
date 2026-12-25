import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, PrimitiveHoveredItem, SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import { linePrice, slopingLabel, type SlopingLine } from "./sloping";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const { color: COLOR, grabPx: GRAB_PX } = DEFAULTS.levels.sloping.style;

/** The newest candle of the chart: open time and length, ms. The rest of the time axis is counted from it. */
export interface TimeAnchor { t: number; tfMs: number }

interface Drawn { line: SlopingLine; x1: number; y1: number; x2: number; y2: number }

/**
 * The 4h Sloping Lines on a chart of any timeframe: from the first touch to the right edge, dashed once broken. Their first
 * touch is mostly older than the candles that are loaded, so the place on the time axis is counted from the newest candle.
 * No `autoscaleInfo`, so a far line never squeezes the candles.
 */
export class SlopingPrimitive implements ISeriesPrimitive<Time> {
  private params: SeriesAttachedParameter<Time> | null = null;
  private lines: readonly SlopingLine[] = [];
  private signature = "";
  private labelInset = 0;
  private readonly views: readonly IPrimitivePaneView[] = [
    { renderer: () => (this.lines.length > 0 ? { draw: (target) => this.draw(target) } : null) },
  ];

  /** `anchor`: null while the chart has no candles. */
  constructor(private readonly anchor: () => TimeAnchor | null) {}

  attached(params: SeriesAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
  }

  setLines(lines: readonly SlopingLine[]): void {
    this.lines = lines;
    const signature = lines.map((l) => `${l.key}|${l.touches}`).join(" ");
    if (signature === this.signature) return;
    this.signature = signature;
    this.params?.requestUpdate();
  }

  /** The labels end at least this many px before the right edge, left of those of the other levels. */
  setLabelInset(px: number): void {
    if (px === this.labelInset) return;
    this.labelInset = px;
    this.params?.requestUpdate();
  }

  /** The line within reach of this point, the nearest one first. */
  at(x: number, y: number): SlopingLine | null {
    let best: { line: SlopingLine; dist: number } | null = null;
    for (const { line, x1, y1, x2, y2 } of this.drawn()) {
      if (x < x1 || x > x2) continue;
      const slope = (y2 - y1) / (x2 - x1);
      const dist = Math.abs(y - y1 - slope * (x - x1)) / Math.hypot(1, slope);
      if (dist <= GRAB_PX && (best === null || dist < best.dist)) best = { line, dist };
    }
    return best?.line ?? null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const line = this.at(x, y);
    return line && { externalId: `sloping|${line.key}`, zOrder: "normal" };
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {}

  /** The lines in px, cut at the left edge of the pane. */
  private drawn(): Drawn[] {
    const anchor = this.anchor();
    if (!this.params || !anchor) return [];
    const { series, chart } = this.params;
    const scale = chart.timeScale();
    const index = scale.timeToIndex((anchor.t / 1000) as Time, true);
    const x0 = index === null ? null : scale.logicalToCoordinate(Number(index) as Logical);
    const before = index === null ? null : scale.logicalToCoordinate((index - 1) as Logical);
    if (x0 === null || before === null || x0 <= before) return [];
    const msPerPx = anchor.tfMs / (x0 - before);
    const right = scale.width();
    return this.lines.flatMap((line) => {
      const x1 = Math.max(0, x0 + (line.t1 - anchor.t) / msPerPx);
      if (x1 >= right) return [];
      const y = (x: number) => series.priceToCoordinate(linePrice(line, anchor.t + (x - x0) * msPerPx));
      const [y1, y2] = [y(x1), y(right)];
      return y1 === null || y2 === null ? [] : [{ line, x1, y1, x2: right, y2 }];
    });
  }

  private draw(target: Target): void {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.font = "10px sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      for (const { line, x1, y1, x2, y2 } of this.drawn()) {
        ctx.save();
        ctx.strokeStyle = COLOR;
        ctx.fillStyle = COLOR;
        ctx.globalAlpha = line.brokenAt === null ? 0.9 : 0.7;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(line.brokenAt === null ? [] : [6, 5]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        const labelX = mediaSize.width - this.labelInset - 6;
        const labelY = y1 + ((y2 - y1) * (labelX - x1)) / (x2 - x1);
        if (labelX > x1 && labelY > 12 && labelY < mediaSize.height) ctx.fillText(slopingLabel(line), labelX, labelY - 3);
        ctx.restore();
      }
    });
  }
}
