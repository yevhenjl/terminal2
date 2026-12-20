import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import { formatUsdt } from "@/lib/book/bins";
import type { Print } from "./tape";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const BUBBLE = DEFAULTS.tape.bubble;
const COLORS = { buy: "#26a69a", sell: "#ef5350" } as const;

/** Radius of a print's circle (PRD §8 «радиус по сумме»): `minPx · √(usdt / chart threshold)`, from minPx to maxPx. */
export function bubbleRadius(usdt: number, chartThreshold: number): number {
  if (!(chartThreshold > 0)) return BUBBLE.minPx;
  return Math.min(BUBBLE.maxPx, Math.max(BUBBLE.minPx, BUBBLE.minPx * Math.sqrt(usdt / chartThreshold)));
}

/** Where in its candle a print falls: the candle's open time (chart seconds) and the share of the candle passed. */
export function candleSlot(time: number, candleMs: number): { open: number; frac: number } {
  const openMs = Math.floor(time / candleMs) * candleMs;
  return { open: openMs / 1000, frac: (time - openMs) / candleMs };
}

/**
 * Prints of `chartThresholdMult` tape thresholds or more as circles on the candles (PRD §8): at the print's price,
 * across its candle by its time, radius by its sum, green for buys and red for sells; the larger ones carry their sum beside them.
 */
export class TapeBubblesPrimitive implements ISeriesPrimitive<Time> {
  private params: SeriesAttachedParameter<Time> | null = null;
  private prints: readonly Print[] = [];
  private chartThreshold = 0;
  private candleMs = 300_000;
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    this.views = [{ renderer: () => (this.prints.length ? { draw: (target) => this.draw(target) } : null) }];
  }

  attached(params: SeriesAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
  }

  setPrints(prints: readonly Print[], chartThreshold: number, candleMs: number): void {
    if (prints === this.prints && chartThreshold === this.chartThreshold && candleMs === this.candleMs) return;
    this.prints = prints;
    this.chartThreshold = chartThreshold;
    this.candleMs = candleMs;
    this.params?.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {}

  private draw(target: Target): void {
    const params = this.params;
    if (!params) return;
    const timeScale = params.chart.timeScale();
    const spacing = timeScale.options().barSpacing;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.font = "bold 9px sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      for (const print of this.prints) {
        const slot = candleSlot(print.time, this.candleMs);
        const center = timeScale.timeToCoordinate(slot.open as Time);
        const y = params.series.priceToCoordinate(print.price);
        if (center === null || y === null) continue;
        const x = center + (slot.frac - 0.5) * spacing;
        const r = bubbleRadius(print.usdt, this.chartThreshold);
        if (x + r < 0 || x - r > mediaSize.width || y + r < 0 || y - r > mediaSize.height) continue;
        const color = COLORS[print.side];
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 1;
        ctx.strokeStyle = color;
        ctx.stroke();
        if (r >= BUBBLE.labelMinPx) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = "#e6e6e6";
          ctx.fillText(formatUsdt(print.usdt), x + r + 2, y); // beside the circle: the sum does not fit inside
        }
      }
      ctx.globalAlpha = 1;
    });
  }
}
