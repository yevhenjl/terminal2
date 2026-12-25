import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, PrimitiveHoveredItem, SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import { timeOnAxis, type TimeAnchor } from "@/lib/chart/time-x";
import type { ImpulsePullback } from "./impulse-pullback";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const { color: COLOR, grabPx: GRAB_PX } = DEFAULTS.fib.pullback;
const { legDash: LEG_DASH, colors: { level: MUTED } } = DEFAULTS.fib;

/** «откат 0.382 — 105.8». */
const levelText = ({ k, price }: { k: number; price: number }): string => `откат ${k} — ${price}`;

/**
 * «Откат импульса»: the Impulse as a dashed line and the levels of its pullback from its end to the right edge, apart from the
 * Fib grid. No `autoscaleInfo`: the grid never squeezes the candles.
 */
export class PullbackPrimitive implements ISeriesPrimitive<Time> {
  private params: SeriesAttachedParameter<Time> | null = null;
  private grid: ImpulsePullback | "none" | null = null;
  private signature = "";
  private labelInset = 0;
  private readonly views: readonly IPrimitivePaneView[] = [
    { renderer: () => (this.grid ? { draw: (target) => this.draw(target) } : null) },
  ];

  /** `anchor`: null while the chart has no candles. */
  constructor(private readonly anchor: () => TimeAnchor | null) {}

  attached(params: SeriesAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
  }

  /** `"none"`: switched on, but the coin has no Impulse; null: switched off. */
  setGrid(grid: ImpulsePullback | "none" | null): void {
    this.grid = grid;
    const signature = JSON.stringify(grid);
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

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const { grid, params } = this;
    if (!grid || grid === "none" || !params) return null;
    const from = this.x(grid.b.t);
    if (from === null || x < from || x > params.chart.timeScale().width()) return null;
    let best: { k: number; dist: number } | null = null;
    for (const { k, price } of grid.levels) {
      const at = params.series.priceToCoordinate(price);
      const dist = at === null ? Infinity : Math.abs(at - y);
      if (dist <= GRAB_PX && (best === null || dist < best.dist)) best = { k, dist };
    }
    return best && { externalId: `pullback|${best.k}`, zOrder: "normal" };
  }

  /** What stands under the pointer, by the id that `hitTest` gave. */
  labelOf(id: unknown): string | undefined {
    const level = this.grid && this.grid !== "none" ? this.grid.levels.find((l) => id === `pullback|${l.k}`) : undefined;
    return level && `Откат импульса ${level.k}: ${level.price}`;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {}

  /** The middle of the chart's candle that holds this moment. */
  private x(t: number): number | null {
    const anchor = this.anchor();
    const axis = this.params && timeOnAxis(this.params.chart.timeScale(), anchor);
    return axis && anchor ? axis.x(Math.floor(t / anchor.tfMs) * anchor.tfMs) : null;
  }

  private draw(target: Target): void {
    const { grid, params } = this;
    if (!grid || !params) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const right = mediaSize.width - this.labelInset - 6;
      ctx.save();
      ctx.font = "10px sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      if (grid === "none") {
        ctx.fillStyle = MUTED;
        ctx.fillText("откат импульса: импульса нет", right, 18);
        ctx.restore();
        return;
      }
      const y = (price: number) => params.series.priceToCoordinate(price);
      const [ax, bx, ay, by] = [this.x(grid.a.t), this.x(grid.b.t), y(grid.a.price), y(grid.b.price)];
      if (ax !== null && bx !== null && ay !== null && by !== null) {
        ctx.strokeStyle = COLOR;
        ctx.fillStyle = COLOR;
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 1;
        ctx.setLineDash(LEG_DASH);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.setLineDash([]);
        for (const level of grid.levels) {
          const at = y(level.price);
          if (at === null) continue;
          const yy = Math.round(at) + 0.5;
          ctx.beginPath();
          ctx.moveTo(Math.max(0, bx), yy);
          ctx.lineTo(mediaSize.width, yy);
          ctx.stroke();
          ctx.fillText(levelText(level), right, yy - 2);
        }
      }
      ctx.restore();
    });
  }
}
