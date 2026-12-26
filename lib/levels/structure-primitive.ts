import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, PrimitiveHoveredItem, SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import { timeOnAxis, type TimeAnchor } from "@/lib/chart/time-x";
import { blockLabel, breakLabel, equalLabel, type StructureModel } from "./structure";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];
type Levels = Pick<StructureModel, "equals" | "breaks" | "blocks">;

const { equal: EQUAL, up: UP, down: DOWN, block: BLOCK, blockAlpha: BLOCK_ALPHA, grabPx: GRAB_PX } = DEFAULTS.levels.structure.style;
const NOTHING: Levels = { equals: [], breaks: [], blocks: [] };

interface Shape { kind: "equal" | "break" | "block"; label: string; color: string; x1: number; x2: number; /** One line, or the two edges of a zone. */ ys: number[]; open: boolean }

/**
 * «Структура» on a chart of any timeframe: equal highs and lows as dashed lines, structure breaks as short lines from the
 * pivot to the candle that closed beyond it, Order Blocks as zones to the right edge. No `autoscaleInfo`, so a far level
 * never squeezes the candles.
 */
export class StructurePrimitive implements ISeriesPrimitive<Time> {
  private params: SeriesAttachedParameter<Time> | null = null;
  private levels: Levels = NOTHING;
  private signature = "";
  private labelInset = 0;
  private readonly views: readonly IPrimitivePaneView[] = [{ renderer: () => (this.levels === NOTHING ? null : { draw: (target) => this.draw(target) }) }];

  /** `anchor`: null while the chart has no candles. */
  constructor(private readonly anchor: () => TimeAnchor | null) {}

  attached(params: SeriesAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
  }

  /** Null: switched off. */
  setLevels(model: Levels | null): void {
    this.levels = model ?? NOTHING;
    const signature = model ? JSON.stringify([model.equals, model.breaks, model.blocks]) : "";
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
    let best: { label: string; dist: number } | null = null;
    for (const { label, x1, x2, ys } of this.shapes()) {
      if (x < x1 || x > x2) continue;
      const dist = Math.min(...ys.map((at) => Math.abs(at - y)));
      if (dist <= GRAB_PX && (best === null || dist < best.dist)) best = { label, dist };
    }
    return best && { externalId: `structure|${best.label}`, zOrder: "normal" };
  }

  /** What stands under the pointer, by the id that `hitTest` gave. */
  labelOf(id: unknown): string | undefined {
    return typeof id === "string" && id.startsWith("structure|") ? id.slice("structure|".length) : undefined;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {}

  /** The levels in px, cut at the edges of the pane. */
  private shapes(): Shape[] {
    const anchor = this.anchor();
    if (!this.params || !anchor) return [];
    const { series, chart } = this.params;
    const scale = chart.timeScale();
    const axis = timeOnAxis(scale, anchor);
    if (!axis) return [];
    const right = scale.width();
    // the middle of the chart's candle that holds this moment
    const x = (t: number) => axis.x(Math.floor(t / anchor.tfMs) * anchor.tfMs);
    const shape = (rest: Omit<Shape, "x1" | "x2" | "ys" | "open">, from: number, to: number | null, prices: number[]): Shape[] => {
      const x1 = Math.max(0, x(from));
      const x2 = to === null ? right : Math.min(right, x(to));
      const ys = prices.map((p) => series.priceToCoordinate(p));
      return x1 >= right || x2 < 0 || x2 < x1 || ys.some((y) => y === null) ? [] : [{ ...rest, x1, x2, ys: ys as number[], open: to === null }];
    };
    const { equals, breaks, blocks } = this.levels;
    return [
      ...blocks.flatMap((b) => shape({ kind: "block", label: blockLabel(b), color: BLOCK }, b.t, null, [b.hi, b.lo])),
      ...equals.flatMap((l) => shape({ kind: "equal", label: equalLabel(l), color: EQUAL }, l.t, l.swept?.t ?? null, [l.price])),
      ...breaks.flatMap((b) => shape({ kind: "break", label: breakLabel(b), color: b.dir === 1 ? UP : DOWN }, b.from, b.t, [b.price])),
    ];
  }

  private draw(target: Target): void {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.font = "10px sans-serif";
      for (const { kind, label, color, x1, x2, ys, open } of this.shapes()) {
        ctx.save();
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        if (kind === "block") {
          const [top, bottom] = ys;
          ctx.globalAlpha = BLOCK_ALPHA;
          ctx.fillRect(x1, top, x2 - x1, Math.max(1, bottom - top));
          ctx.globalAlpha = 0.9;
          ctx.textBaseline = "top";
          ctx.fillText(label, x1 + 4, top + 2);
        } else {
          const y = Math.round(ys[0]) + 0.5;
          ctx.globalAlpha = 0.9;
          ctx.setLineDash(kind === "equal" ? [3, 3] : []);
          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(x2, y);
          ctx.stroke();
          ctx.textBaseline = "bottom";
          ctx.textAlign = kind === "break" ? "center" : "right";
          // left of the other labels, but never left of its own line
          const beside = Math.max(mediaSize.width - this.labelInset - 6, x1 + ctx.measureText(label).width);
          ctx.fillText(label, kind === "break" ? (x1 + x2) / 2 : open ? beside : x2, y - 2);
        }
        ctx.restore();
      }
    });
  }
}
