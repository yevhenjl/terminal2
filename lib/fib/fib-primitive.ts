import type {
  AutoscaleInfo, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView,
  SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import type { ChartLevel } from "@/lib/chart/chart-level";
import { autoscaleRange, inZone, type FibLevel } from "./levels";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const [ZONE_FROM, ZONE_TO] = DEFAULTS.fib.zones.highlight;
const EMPHASIZED: readonly number[] = DEFAULTS.fib.zones.emphasized;
const { accent: ACCENT, level: LEVEL_COLOR } = DEFAULTS.fib.colors;
const FLASH_BLINK_MS = DEFAULTS.fib.blinkMs;
const ALPHA = DEFAULTS.fib.alpha;
const LEG_DASH = [...DEFAULTS.fib.legDash];
// Height a label takes above or below its line; a dim label that would cross a zone label is left out
const LABEL_PX = 14;

export interface FibGrid {
  /** Open time of the anchor candle in seconds (chart time). */
  time: number;
  /** Index of the anchor candle in the series (the chart's logical index). */
  index: number;
  /** High of the anchor candle: the marker stands above it. */
  high: number;
  /** Every level of `DEFAULTS.fib.levels`; drawing filters them by `visible`. */
  levels: FibLevel[];
  /** How the anchor was chosen: auto, auto past a doji, by `Alt+click`, the Swing Leg, or no Swing Leg found. */
  anchor: "auto" | "fallback" | "manual" | "leg" | "noLeg";
  /** The Swing Leg A → B (chart times in seconds), drawn dashed; null for a candle anchor. */
  leg?: { aTime: number; aPrice: number; bTime: number; bPrice: number } | null;
}

/** Level labels: «1.414 — 102.83». */
export const levelLabel = (k: number, price: string): string => `${k} — ${price}`;

/** Marker text above an anchor that is not the plain auto one. */
export const anchorMarker = (anchor: FibGrid["anchor"]): string | null =>
  anchor === "fallback" ? "Фибо: пред. свеча"
    : anchor === "manual" ? "Фибо: вручную"
      : anchor === "noLeg" ? "Фибо: колено не найдено"
        : null;

/**
 * The Fib grid of PRD §7 as one series primitive: lines from the anchor candle to the right edge, the 1.414–1.618
 * zone filled in the accent colour with 2 px lines and bold labels, its two prices on the price axis, the other
 * levels thin and grey. `autoscaleInfo()` keeps every level up to 1.618 on screen.
 */
export class FibPrimitive implements ISeriesPrimitive<Time> {
  private params: SeriesAttachedParameter<Time> | null = null;
  private grid: FibGrid | null = null;
  private visible = new Set<number>(DEFAULTS.fib.levels);
  private shown = true;
  private inside: boolean | null = null;
  private flashUntil = 0;
  private flashTimer: ReturnType<typeof setInterval> | null = null;
  private readonly paneView: IPrimitivePaneView;
  private readonly views: readonly IPrimitivePaneView[];
  private axisViews: readonly ISeriesPrimitiveAxisView[] = [];

  constructor(private readonly now: () => number = Date.now) {
    this.paneView = { renderer: () => (this.drawable() ? { draw: (target) => this.draw(target) } : null) };
    this.views = [this.paneView];
    this.axisViews = this.makeAxisViews();
  }

  attached(params: SeriesAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
    this.stopFlash();
  }

  /** Replaces the grid (a rebuild after a close, a new anchor, a new orientation), or removes it with null. */
  setGrid(grid: FibGrid | null): void {
    const same = grid && this.grid && grid.time === this.grid.time && grid.anchor === this.grid.anchor
      && grid.leg?.aTime === this.grid.leg?.aTime
      && grid.levels.every((l, i) => this.grid?.levels[i]?.price === l.price);
    this.grid = grid;
    if (!same) {
      // A new grid only remembers where the price is: entering it later flashes, standing in it now does not
      this.inside = null;
      this.update();
    }
  }

  /** Labels move left by this many px, out of the way of the order book strip along the right edge (PRD §6). */
  setLabelInset(px: number): void {
    if (px === this.labelInset) return;
    this.labelInset = px;
    this.update();
  }

  private labelInset = 0;
  /** Where the last draw put the text of each level. */
  private readonly textBoxes = new Map<number, NonNullable<ChartLevel["textBox"]>>();

  setVisibleLevels(ks: readonly number[]): void {
    this.visible = new Set(ks);
    this.update();
  }

  setShown(shown: boolean): void {
    if (shown === this.shown) return;
    this.shown = shown;
    if (!shown) this.stopFlash();
    this.update();
  }

  /** The last price; entering the 1.414–1.618 zone from outside makes the fill blink for `flashMs`. */
  setPrice(price: number | null): void {
    const zone = this.zone();
    if (price === null || !zone) return;
    const now = inZone(price, zone[0].price, zone[1].price);
    const entered = this.inside === false && now;
    this.inside = now;
    if (entered && this.shown) this.startFlash();
  }

  /** True while the zone fill is blinking. */
  flashing(): boolean {
    return this.now() < this.flashUntil;
  }

  /**
   * The levels drawn, for the «алерт» button (PRD §13.4). Beside the order book strip only a stub of a line on the last
   * candle is left, so the texts count too.
   */
  levels(): ChartLevel[] {
    const grid = this.grid;
    if (!this.drawable() || !grid) return [];
    const fromX = this.left(grid);
    return grid.levels.filter((l) => this.lineShown(l.k)).map(({ k, price }) => ({
      key: `fib|${k}`, label: `Фибо ${k}`, price, fromX, textBox: this.textBoxes.get(k),
    }));
  }

  autoscaleInfo(_from: number, to: number): AutoscaleInfo | null {
    // an anchor right of the view draws nothing, so it must not stretch the scale of the older candles on screen
    if (!this.drawable() || !this.grid || this.grid.index > to) return null;
    const range = autoscaleRange(this.grid.levels, ZONE_TO);
    return range ? { priceRange: range } : null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  updateAllViews(): void {}

  private drawable(): boolean {
    return this.shown && this.grid !== null;
  }

  /** Where the lines start: at the anchor candle. */
  private left(grid: FibGrid): number {
    return Math.max(0, this.params?.chart.timeScale().timeToCoordinate(grid.time as Time) ?? 0);
  }

  private lineShown(k: number): boolean {
    return k === ZONE_FROM || k === ZONE_TO || this.visible.has(k);
  }

  private zone(): [FibLevel, FibLevel] | null {
    const from = this.grid?.levels.find((l) => l.k === ZONE_FROM);
    const to = this.grid?.levels.find((l) => l.k === ZONE_TO);
    return from && to ? [from, to] : null;
  }

  private update(): void {
    // a new array tells lightweight-charts the axis labels changed
    this.axisViews = this.makeAxisViews();
    this.params?.requestUpdate();
  }

  private startFlash(): void {
    this.flashUntil = this.now() + DEFAULTS.fib.flashMs;
    this.params?.requestUpdate();
    if (this.flashTimer) return;
    this.flashTimer = setInterval(() => {
      this.params?.requestUpdate();
      if (!this.flashing()) this.stopFlash();
    }, FLASH_BLINK_MS);
  }

  private stopFlash(): void {
    if (this.flashTimer) clearInterval(this.flashTimer);
    this.flashTimer = null;
    this.flashUntil = 0;
  }

  private format(price: number): string {
    return this.params?.series.priceFormatter().format(price) ?? String(price);
  }

  private y(price: number): number | null {
    return this.params?.series.priceToCoordinate(price) ?? null;
  }

  private makeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    if (!this.drawable()) return [];
    const zone = this.zone();
    if (!zone) return [];
    return zone.map((level) => ({
      coordinate: () => this.y(level.price) ?? -100,
      text: () => this.format(level.price),
      textColor: () => "#000000",
      backColor: () => ACCENT,
      visible: () => this.y(level.price) !== null,
    }));
  }

  private draw(target: Target): void {
    const grid = this.grid;
    const params = this.params;
    if (!grid || !params) return;
    const x0 = params.chart.timeScale().timeToCoordinate(grid.time as Time) ?? 0;
    const zone = this.zone();
    // blinking: bright and dim halves of each FLASH_BLINK_MS period
    const bright = this.flashing() && Math.floor(this.now() / FLASH_BLINK_MS) % 2 === 0;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      this.textBoxes.clear();
      if (grid.leg) this.drawLeg(ctx, grid.leg);
      const right = mediaSize.width;
      const left = this.left(grid);
      if (left >= right) return;
      if (zone) {
        const ya = this.y(zone[0].price);
        const yb = this.y(zone[1].price);
        if (ya !== null && yb !== null) {
          ctx.globalAlpha = bright ? ALPHA.zoneFlash : ALPHA.zone;
          ctx.fillStyle = ACCENT;
          ctx.fillRect(left, Math.min(ya, yb), right - left, Math.abs(yb - ya));
        }
      }
      ctx.textAlign = "right";
      // where the zone's two labels sit: outside the zone, so a thin zone does not stack them on each other
      const zoneLabels: { k: number; y: number; below: boolean }[] = [];
      if (zone) {
        const ya = this.y(zone[0].price);
        const yb = this.y(zone[1].price);
        if (ya !== null && yb !== null) zoneLabels.push({ k: zone[0].k, y: ya, below: ya > yb }, { k: zone[1].k, y: yb, below: yb > ya });
      }
      const labelSpan = (y: number, below: boolean): [number, number] => (below ? [y, y + LABEL_PX] : [y - LABEL_PX, y]);
      for (const level of grid.levels) {
        const isZone = level.k === ZONE_FROM || level.k === ZONE_TO;
        if (!this.lineShown(level.k)) continue;
        const y = this.y(level.price);
        if (y === null) continue;
        ctx.globalAlpha = isZone ? 1 : EMPHASIZED.includes(level.k) ? ALPHA.emphasized : ALPHA.level;
        ctx.strokeStyle = isZone ? ACCENT : LEVEL_COLOR;
        ctx.lineWidth = isZone ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(left, Math.round(y) + (isZone ? 0 : 0.5));
        ctx.lineTo(right, Math.round(y) + (isZone ? 0 : 0.5));
        ctx.stroke();
        const below = zoneLabels.find((z) => z.k === level.k)?.below ?? false;
        const [top, bottom] = labelSpan(y, below);
        if (!isZone && zoneLabels.some((z) => {
          const [zt, zb] = labelSpan(z.y, z.below);
          return top < zb && bottom > zt;
        })) continue;
        ctx.fillStyle = isZone ? ACCENT : LEVEL_COLOR;
        ctx.font = isZone ? "bold 12px sans-serif" : "10px sans-serif";
        ctx.textBaseline = below ? "top" : "bottom";
        const text = levelLabel(level.k, this.format(level.price));
        const textRight = right - this.labelInset - 6;
        ctx.fillText(text, textRight, below ? y + 3 : y - 3);
        this.textBoxes.set(level.k, { left: textRight - ctx.measureText(text).width, right: textRight, top, bottom });
      }
      const marker = anchorMarker(grid.anchor);
      const yHigh = this.y(grid.high);
      if (marker && x0 >= 0 && yHigh !== null) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = ACCENT;
        ctx.beginPath();
        ctx.moveTo(x0 - 4, yHigh - 10);
        ctx.lineTo(x0 + 4, yHigh - 10);
        ctx.lineTo(x0, yHigh - 4);
        ctx.closePath();
        ctx.fill();
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.font = "10px sans-serif";
        ctx.fillText(marker, x0, yHigh - 12);
      }
      ctx.globalAlpha = 1;
    });
  }

  /** The Swing Leg A–B as a dashed accent line (PRD §7 item 4). */
  private drawLeg(ctx: CanvasRenderingContext2D, leg: NonNullable<FibGrid["leg"]>): void {
    const ts = this.params?.chart.timeScale();
    const xa = ts?.timeToCoordinate(leg.aTime as Time) ?? null;
    const xb = ts?.timeToCoordinate(leg.bTime as Time) ?? null;
    const ya = this.y(leg.aPrice);
    const yb = this.y(leg.bPrice);
    if (xa === null || xb === null || ya === null || yb === null) return;
    ctx.save();
    ctx.globalAlpha = ALPHA.leg;
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1.5;
    ctx.setLineDash(LEG_DASH);
    ctx.beginPath();
    ctx.moveTo(xa, ya);
    ctx.lineTo(xb, yb);
    ctx.stroke();
    ctx.restore();
  }
}
