import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import type { ChartLevel } from "@/lib/chart/chart-level";
import type { HtfTF } from "@/lib/types";
import { HTF_LABEL, type PeriodLevel, type PeriodLevelKind } from "./period";
import { zoneAlpha, zoneLabel, type ShownZone } from "./zones";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const STYLE = DEFAULTS.levels.style;
const ZONE = DEFAULTS.levels.zoneStyle;
// PRD §5 table: PH / PL solid 2, O dashed 2, PM dotted 1, POC purple dashed, PC dotted
const LINE: Record<PeriodLevelKind, { width: number; dash: number[] }> = {
  PH: { width: 2, dash: [] },
  PL: { width: 2, dash: [] },
  O: { width: 2, dash: [8, 5] },
  PM: { width: 1, dash: [1, 3] },
  POC: { width: 1.5, dash: [6, 4] },
  PC: { width: 1, dash: [1, 3] },
};
const LABEL_PX = 12;
// two labels side by side fit in the column the Fib labels keep free (`levels.style.labelColumnPx`)
const MAX_LABEL_SPAN_PX = DEFAULTS.levels.style.labelColumnPx - 6;

/** Text beside a line: «1д PH». */
export const periodLabel = (htf: HtfTF, kind: PeriodLevelKind): string => `${HTF_LABEL[htf]} ${kind}`;

export interface HtfLevelsFrame {
  htf: HtfTF;
  lines: PeriodLevel[];
  /** Layer 2: the HTF Zones to fill, with their labels on the price axis. */
  zones?: ShownZone[];
}

const zoneColor = (z: ShownZone) => (z.role === "R" ? ZONE.resistance : ZONE.support);

/** «rgba(…)» of a «#rrggbb» colour at `alpha`. */
function rgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha.toFixed(3)})`;
}

/**
 * Layer 1 of the higher-timeframe levels (PRD §5 «Отрисовка») as one series primitive: horizontal lines across the
 * main pane with short labels at the right edge of the candle area, and Layer 2's zones as bands filled red
 * (resistance) or green (support), more opaque the stronger they are, each with a label «1Д R S7» on the price axis
 * at its middle. No `autoscaleInfo`, so a far level never squeezes the candles.
 */
export class HtfLevelsPrimitive implements ISeriesPrimitive<Time> {
  private params: SeriesAttachedParameter<Time> | null = null;
  private frame: HtfLevelsFrame | null = null;
  private labelInset = 0;
  private readonly views: readonly IPrimitivePaneView[];
  private axisViews: readonly ISeriesPrimitiveAxisView[] = [];

  constructor() {
    // the zone fills go under the candles, the edges, lines and labels over them
    this.views = [
      { zOrder: () => "bottom", renderer: () => (this.frame?.zones?.length ? { draw: (target) => this.drawFills(target) } : null) },
      { renderer: () => (this.frame ? { draw: (target) => this.draw(target) } : null) },
    ];
  }

  attached(params: SeriesAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
  }

  /** New lines, or null to clear them all (switch «Выкл», a symbol without the previous period). */
  setFrame(frame: HtfLevelsFrame | null): void {
    const same = frame === this.frame || (frame && this.frame && frame.htf === this.frame.htf
      && frame.lines.length === this.frame.lines.length
      && frame.lines.every((l, i) => {
        const o = this.frame?.lines[i];
        return o && o.kind === l.kind && o.price === l.price && o.touched === l.touched;
      })
      && sameZones(frame.zones ?? [], this.frame.zones ?? []));
    this.frame = frame;
    // a new array tells lightweight-charts the axis labels changed (rebuilt even when equal: they read this frame)
    this.axisViews = this.makeAxisViews();
    if (!same) this.params?.requestUpdate();
  }

  /** The lines drawn across the pane, both edges of every zone among them, for the «алерт» button (PRD §13.4). */
  levels(): ChartLevel[] {
    const { frame } = this;
    if (!frame) return [];
    return [
      ...frame.lines.map(({ kind, price }) => ({ key: kind, label: periodLabel(frame.htf, kind), price })),
      ...(frame.zones ?? []).flatMap((z) => (["lo", "hi"] as const).map((edge) => (
        { key: `${z.key}|${edge}`, label: zoneLabel(frame.htf, z), price: z[edge] }
      ))),
    ];
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  private makeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const frame = this.frame;
    if (!frame?.zones) return [];
    return frame.zones.map((z) => {
      const mid = (z.lo + z.hi) / 2;
      const y = () => this.params?.series.priceToCoordinate(mid) ?? null;
      return {
        coordinate: () => y() ?? -100,
        text: () => zoneLabel(frame.htf, z),
        textColor: () => "#ffffff",
        backColor: () => zoneColor(z),
        visible: () => y() !== null,
      };
    });
  }

  /** Labels move left by this many px, out of the way of the order book strip along the right edge (PRD §6). */
  setLabelInset(px: number): void {
    if (px === this.labelInset) return;
    this.labelInset = px;
    this.params?.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {}

  private drawFills(target: Target): void {
    const zones = this.frame?.zones;
    const series = this.params?.series;
    if (!zones || !series) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const z of zones) {
        const top = series.priceToCoordinate(z.hi);
        const bottom = series.priceToCoordinate(z.lo);
        if (top === null || bottom === null) continue;
        ctx.fillStyle = rgba(zoneColor(z), zoneAlpha(z.strength));
        ctx.fillRect(0, Math.min(top, bottom), mediaSize.width, Math.max(1, Math.abs(bottom - top)));
      }
    });
  }

  private draw(target: Target): void {
    const frame = this.frame;
    const series = this.params?.series;
    if (!frame || !series) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const right = mediaSize.width;
      for (const z of frame.zones ?? []) {
        const top = series.priceToCoordinate(z.hi);
        const bottom = series.priceToCoordinate(z.lo);
        if (top === null || bottom === null) continue;
        const y0 = Math.min(top, bottom);
        const h = Math.max(1, Math.abs(bottom - top));
        if (y0 > mediaSize.height || y0 + h < 0) continue;
        // thin edges so a pale zone still reads as a band; a broken zone (role flipped) has dashed edges
        ctx.save();
        ctx.strokeStyle = rgba(zoneColor(z), Math.min(1, zoneAlpha(z.strength) * 2));
        ctx.lineWidth = 1;
        ctx.setLineDash(z.broken ? [4, 4] : []);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(y0) + 0.5);
        ctx.lineTo(right, Math.round(y0) + 0.5);
        ctx.moveTo(0, Math.round(y0 + h) - 0.5);
        ctx.lineTo(right, Math.round(y0 + h) - 0.5);
        ctx.stroke();
        ctx.restore();
      }
      ctx.font = "10px sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      const placed: { y: number; left: number; right: number }[] = [];
      // the stronger lines take the right-most label slot first
      const order: PeriodLevelKind[] = ["PH", "PL", "O", "POC", "PM", "PC"];
      const lines = [...frame.lines].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
      for (const line of lines) {
        const y = series.priceToCoordinate(line.price);
        if (y === null) continue;
        const style = LINE[line.kind];
        const color = line.kind === "POC" ? STYLE.poc : STYLE.period;
        const alpha = line.kind === "POC" && line.touched ? STYLE.pocTouchedAlpha : 1;
        const yy = Math.round(y) + (style.width % 2 === 1 ? 0.5 : 0);
        ctx.save();
        ctx.globalAlpha = alpha * (line.kind === "PM" || line.kind === "PC" ? 0.8 : 0.9);
        ctx.strokeStyle = color;
        ctx.lineWidth = style.width;
        ctx.setLineDash(style.dash);
        ctx.beginPath();
        ctx.moveTo(0, yy);
        ctx.lineTo(right, yy);
        ctx.stroke();
        ctx.restore();
        // a label off the pane takes no slot; one that would overlap a label already placed on about the same height
        // moves one slot left, a third one is left out (it would run into the Fib labels left of this column)
        if (y < 0 || y > mediaSize.height) continue;
        const text = periodLabel(frame.htf, line.kind);
        const width = ctx.measureText(text).width;
        const edge = right - this.labelInset - 6;
        let labelRight = edge;
        for (let moved = true; moved;) {
          moved = false;
          for (const p of placed) {
            if (Math.abs(p.y - y) < LABEL_PX && labelRight > p.left - 4 && labelRight - width < p.right + 4) {
              labelRight = p.left - 6;
              moved = true;
            }
          }
        }
        if (edge - (labelRight - width) > MAX_LABEL_SPAN_PX) continue;
        placed.push({ y, left: labelRight - width, right: labelRight });
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.fillText(text, labelRight, y - 2);
      }
      ctx.globalAlpha = 1;
    });
  }
}

function sameZones(a: readonly ShownZone[], b: readonly ShownZone[]): boolean {
  return a.length === b.length && a.every((z, i) => {
    const o = b[i];
    return o.lo === z.lo && o.hi === z.hi && o.role === z.role && o.strength === z.strength && o.broken === z.broken;
  });
}
