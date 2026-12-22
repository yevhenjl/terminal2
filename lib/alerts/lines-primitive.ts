import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, PrimitiveHoveredItem, SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import type { PriceAlert } from "@/lib/types";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const { color: COLOR, grabPx: GRAB_PX } = DEFAULTS.alerts.style;
const BELL_X = 14;
const ARROW: Record<PriceAlert["kind"], string> = { crossUp: "↑", crossDown: "↓", cross: "↕" };

/** What stands beside the bell: the direction, the timeframe of a close alert, ⟳ for a repeating one. */
export const alertLabel = ({ kind, trigger, tf, repeat }: PriceAlert): string =>
  [ARROW[kind], trigger === "close" ? tf : null, repeat ? "⟳" : null].filter(Boolean).join(" ");

/**
 * The Price Alerts of the chart's symbol (PRD §13.4): a line across the main pane with a bell at its left end, the end the
 * order book strip and the level labels leave free, and the price on the axis. No `autoscaleInfo`, so a far alert never
 * squeezes the candles.
 */
export class AlertLinesPrimitive implements ISeriesPrimitive<Time> {
  private params: SeriesAttachedParameter<Time> | null = null;
  private alerts: readonly PriceAlert[] = [];
  /** An alert under the mouse, drawn at the pointer's price until it is dropped. */
  private dragged: { id: string; price: number } | null = null;
  private axisViews: readonly ISeriesPrimitiveAxisView[] = [];
  private readonly views: readonly IPrimitivePaneView[] = [
    { zOrder: () => "top", renderer: () => (this.alerts.length > 0 ? { draw: (target) => this.draw(target) } : null) },
  ];

  attached(params: SeriesAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
  }

  setAlerts(alerts: readonly PriceAlert[]): void {
    this.alerts = alerts;
    this.redraw();
  }

  setDragged(dragged: { id: string; price: number } | null): void {
    this.dragged = dragged;
    this.redraw();
  }

  /** The alert whose line is within reach of this height of the pane, the nearest one first. */
  at(y: number): PriceAlert | null {
    let best: { alert: PriceAlert; dist: number } | null = null;
    for (const alert of this.alerts) {
      const line = this.y(alert);
      const dist = line === null ? Infinity : Math.abs(line - y);
      if (dist <= GRAB_PX && (best === null || dist < best.dist)) best = { alert, dist };
    }
    return best?.alert ?? null;
  }

  hitTest(_x: number, y: number): PrimitiveHoveredItem | null {
    const alert = this.at(y);
    return alert && { cursorStyle: "ns-resize", externalId: `alert|${alert.id}`, zOrder: "top", hitTestPriority: 1 };
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  updateAllViews(): void {}

  private price(alert: PriceAlert): number {
    return this.dragged?.id === alert.id ? this.dragged.price : alert.price;
  }

  private y(alert: PriceAlert): number | null {
    return this.params?.series.priceToCoordinate(this.price(alert)) ?? null;
  }

  private redraw(): void {
    // a new array tells lightweight-charts that the axis labels changed
    this.axisViews = this.alerts.map((alert) => ({
      coordinate: () => this.y(alert) ?? -100,
      text: () => this.params?.series.priceFormatter().format(this.price(alert)) ?? "",
      textColor: () => "#1b1b1f",
      backColor: () => COLOR,
      visible: () => this.y(alert) !== null,
    }));
    this.params?.requestUpdate();
  }

  private draw(target: Target): void {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = COLOR;
      ctx.lineWidth = 1;
      ctx.font = "11px sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      for (const alert of this.alerts) {
        const y = this.y(alert);
        if (y === null || y < 0 || y > mediaSize.height) continue;
        const line = Math.round(y) + 0.5;
        ctx.setLineDash([6, 3]);
        ctx.beginPath();
        ctx.moveTo(0, line);
        ctx.lineTo(mediaSize.width, line);
        ctx.stroke();
        ctx.setLineDash([]);
        drawBell(ctx, BELL_X, line - 3);
        ctx.fillText(alertLabel(alert), BELL_X + 10, line - 2);
      }
      ctx.restore();
    });
  }
}

/** A bell 10 px wide and 11 px high, standing on `bottom`. */
function drawBell(ctx: CanvasRenderingContext2D, x: number, bottom: number): void {
  ctx.beginPath();
  ctx.moveTo(x - 5, bottom - 2);
  ctx.quadraticCurveTo(x - 3.5, bottom - 3.5, x - 3.5, bottom - 6);
  ctx.arc(x, bottom - 7, 3.5, Math.PI, 0);
  ctx.quadraticCurveTo(x + 3.5, bottom - 3.5, x + 5, bottom - 2);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, bottom - 1.5, 1.5, 0, Math.PI);
  ctx.fill();
}
