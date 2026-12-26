import type {
  AutoscaleInfo, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, PrimitiveHoveredItem,
  SeriesAttachedParameter, Time,
} from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import type { ChartLevel } from "@/lib/chart/chart-level";
import type { ReversalPlan } from "@/lib/types";
import { paysOff } from "./plan";
import { linePrice, PLAN_LINES, planLines, type PlanLine } from "./plan-lines";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const STYLE = DEFAULTS.reversal.style;
const FONT = "11px sans-serif";
/** Height a label takes; two of them never stand closer. */
const LABEL_PX = 15;
/** Between a label and the rectangle. */
const GAP_PX = 6;
/** Room for the longest label; with less of it left of the rectangle the labels go inside. */
const LABEL_ROOM_PX = 200;

export interface PlanFrame {
  /** «Триггер»: the plan with the trader's own stop and takes; in «Отмена» the one that was cancelled, after its end the one that is over. */
  plan: ReversalPlan | null;
  /** It stands no more: grey, without labels on the axis, and its lines cannot be dragged. */
  cancelled: boolean;
  /** «Истощение»: what a 1m close has to break, drawn from the candle of B on. */
  trigger: { price: number; fromT: number } | null;
  /** The manual calculator waits for the stop: only the entry is known. */
  entry?: { price: number; t: number } | null;
  /** A plan of the manual calculator, which may stand on an old candle. */
  manual?: boolean;
  /** Length of the chart's candles, ms. */
  candleMs: number;
}

/** A line of the plan as it is drawn. */
interface DrawnLine {
  key: "entry" | PlanLine;
  price: number;
  y: number;
  text: string;
  color: string;
  /** Top of its label; apart from the line when that would cover another label. */
  labelTop: number;
}

/** Where the rectangle and its lines stand, px. */
interface Span {
  left: number;
  right: number;
  lineLeft: number;
  /** Where the labels begin when they stand inside the rectangle; null when they end at `lineLeft`. */
  labelLeft: number | null;
}

const NAME: Record<DrawnLine["key"], string> = { entry: "Вход", sl: "SL", tp1: "TP1", tp2: "TP2", tp3: "TP3" };

const nameOf = (plan: ReversalPlan, key: DrawnLine["key"]): string => (key === "tp1" && plan.exit === "single" ? "TP" : NAME[key]);

/** «+1.31%», with a real minus. */
const signed = (x: number, digits: number): string => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(digits)}`;

/** The text at a line: name, price, distance from the entry in %, and R after costs (the stop costs 1R by definition). */
export function lineText(plan: ReversalPlan, key: DrawnLine["key"], format: (price: number) => string): string {
  if (key === "entry") return `${NAME.entry} ${format(plan.entry)}`;
  const price = linePrice(plan, key);
  const r = key === "sl" ? -1 : plan.rrNet[PLAN_LINES.indexOf(key) - 1];
  return `${nameOf(plan, key)} ${format(price)} · ${signed((price / plan.entry - 1) * 100, 2)}% · ${signed(r, key === "sl" ? 0 : 2)}R`;
}

/** Tops of the labels of lines at `ys`, given from the entry outwards: each at its line or pushed on by the one before it. */
export function labelTops(entryY: number, ys: readonly number[], down: boolean): number[] {
  const d = down ? 1 : -1;
  let last = entryY;
  return ys.map((y) => {
    last = d * (y - last) < LABEL_PX ? last + d * LABEL_PX : y;
    return last - LABEL_PX / 2;
  });
}

/** Not worth taking as it stands: a stop that is too wide, or takes that do not pay the costs. */
export const isGrey = (plan: ReversalPlan): boolean => plan.wideStop || !paysOff(plan);

/**
 * The Trade Plan on the chart (PRD §10.7): like the position tool of trading terminals, from the trigger candle to the
 * right edge, red to the stop and three green bands to the takes, each line with its price, % and R at the left end and
 * its price on the axis. Before the Trigger only the dashed level that a 1m close has to break.
 */
export class PlanPrimitive implements ISeriesPrimitive<Time> {
  private params: SeriesAttachedParameter<Time> | null = null;
  private frame: PlanFrame | null = null;
  private axisViews: readonly ISeriesPrimitiveAxisView[] = [];
  private labelInset = 0;
  /** The scale must not run away from the pointer while a line is dragged. */
  private heldRange: { minValue: number; maxValue: number } | null = null;
  /** Where the last draw put the label of each line. */
  private readonly boxes = new Map<string, NonNullable<ChartLevel["textBox"]>>();
  private readonly views: readonly IPrimitivePaneView[] = [
    { zOrder: () => "bottom", renderer: () => (this.frame?.plan ? { draw: (target) => this.drawBands(target) } : null) },
    { zOrder: () => "top", renderer: () => (this.frame ? { draw: (target) => this.drawLines(target) } : null) },
  ];

  attached(params: SeriesAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
  }

  setFrame(frame: PlanFrame | null): void {
    if (frame === null && this.frame === null) return;
    this.frame = frame;
    this.boxes.clear();
    this.update();
  }

  /** The labels end at least this many px before the right edge, where the order book strip and the labels of other levels are. */
  setLabelInset(px: number): void {
    if (px === this.labelInset) return;
    this.labelInset = px;
    this.update();
  }

  holdScale(hold: boolean): void {
    this.heldRange = hold ? this.range() : null;
    this.update();
  }

  /** The line that a press here would drag: the one whose label it is on, else the nearest within reach. */
  lineAt(x: number, y: number): PlanLine | null {
    const plan = this.live();
    // right of the pane is the price scale, which is dragged itself
    if (!plan || x >= (this.params?.chart.timeScale().width() ?? 0)) return null;
    for (const line of planLines(plan)) {
      const box = this.boxes.get(line);
      if (box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return line;
    }
    const span = this.span(plan.entryT);
    if (!span || x < span.lineLeft) return null;
    let best: { line: PlanLine; dist: number } | null = null;
    for (const line of planLines(plan)) {
      const lineY = this.y(linePrice(plan, line));
      const dist = lineY === null ? Infinity : Math.abs(lineY - y);
      if (dist <= STYLE.grabPx && (best === null || dist < best.dist)) best = { line, dist };
    }
    return best?.line ?? null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const line = this.lineAt(x, y);
    // above the alert lines: one on the stop itself must not keep the stop from being dragged
    return line && { cursorStyle: "ns-resize", externalId: `plan|${line}`, zOrder: "top", hitTestPriority: 2 };
  }

  /** The lines that an alert can be put on (PRD §13.4). */
  levels(): ChartLevel[] {
    const { trigger } = this.frame ?? {};
    if (trigger) return [{ key: "plan|trigger", label: "слом структуры", price: trigger.price, fromX: this.triggerSpan(trigger)?.lineLeft, textBox: this.boxes.get("trigger") }];
    const plan = this.live();
    const fromX = plan ? this.span(plan.entryT)?.lineLeft : undefined;
    if (!plan || fromX === undefined) return [];
    return planLines(plan).map((line) => ({ key: `plan|${line}`, label: `${nameOf(plan, line)} плана`, price: linePrice(plan, line), fromX, textBox: this.boxes.get(line) }));
  }

  /**
   * The whole plan fits on the screen, but not when the trader looks at older candles; a manual plan of long ago does not
   * squeeze the newest ones either.
   */
  autoscaleInfo(from: number, to: number): AutoscaleInfo | null {
    const plan = this.live();
    const priceRange = this.heldRange ?? this.range();
    const index = plan && this.indexOf(plan.entryT);
    if (!priceRange || index === null || index > to || (this.frame?.manual && index < from)) return null;
    return { priceRange };
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  updateAllViews(): void {}

  /** The plan while it stands. */
  private live(): ReversalPlan | null {
    return this.frame && !this.frame.cancelled ? this.frame.plan : null;
  }

  private range(): { minValue: number; maxValue: number } | null {
    const plan = this.live();
    return plan && { minValue: Math.min(plan.sl, ...plan.tp), maxValue: Math.max(plan.sl, ...plan.tp) };
  }

  /** The candle that closed at this moment, or held it. */
  private candleOf(t: number): Time {
    const { candleMs } = this.frame!;
    return ((Math.floor((t - 1) / candleMs) * candleMs) / 1000) as Time;
  }

  private indexOf(t: number): number | null {
    return this.params?.chart.timeScale().timeToIndex(this.candleOf(t), true) ?? null;
  }

  /** From the candle of that moment to the right edge; null when the candle is right of the view. */
  private span(t: number): Span | null {
    const timeScale = this.params?.chart.timeScale();
    const index = this.indexOf(t);
    if (!timeScale || index === null) return null;
    const right = timeScale.width();
    const candle = timeScale.logicalToCoordinate(index as Parameters<typeof timeScale.logicalToCoordinate>[0]);
    if (candle === null || candle > right) return null;
    const left = Math.max(0, candle);
    const labelRight = Math.min(left - GAP_PX, right - this.labelInset);
    // the plan's card stands over the left of the chart: a label there could not be read
    const lastLeft = Math.max(0, right - this.labelInset - LABEL_ROOM_PX);
    const covered = this.frame?.cancelled ? 0 : Math.min(STYLE.cardPx, lastLeft);
    // the lines reach their labels
    return labelRight >= covered + LABEL_ROOM_PX
      ? { left, right, lineLeft: labelRight, labelLeft: null }
      : { left, right, lineLeft: left, labelLeft: Math.min(Math.max(left, covered) + GAP_PX, lastLeft) };
  }

  /** `fromT` is the open time of a candle, which `candleOf` takes for the end of the one before. */
  private triggerSpan({ fromT }: { fromT: number }): Span | null {
    return this.span(fromT + 1);
  }

  private y(price: number): number | null {
    return this.params?.series.priceToCoordinate(price) ?? null;
  }

  private format = (price: number): string => this.params?.series.priceFormatter().format(price) ?? String(price);

  private update(): void {
    // a new array tells lightweight-charts that the axis labels changed
    const { trigger, entry } = this.frame ?? {};
    const plan = this.live();
    const label = (price: number, color: string, textColor = "#ffffff"): ISeriesPrimitiveAxisView => ({
      coordinate: () => this.y(price) ?? -100, text: () => this.format(price), textColor: () => textColor, backColor: () => color,
      visible: () => this.y(price) !== null,
    });
    this.axisViews = trigger ? [label(trigger.price, STYLE.trigger, "#1b1b1f")]
      : entry ? [label(entry.price, STYLE.entry, "#1b1b1f")]
      : plan ? planLines(plan).map((line) => label(linePrice(plan, line), lineColor(plan, line, false))) : [];
    this.params?.requestUpdate();
  }

  private drawBands(target: Target): void {
    const { plan, cancelled } = this.frame ?? {};
    const span = plan && this.span(plan.entryT);
    if (!plan || !span) return;
    const grey = cancelled || isGrey(plan);
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      const band = (from: number, to: number, color: string, alpha: number) => {
        const [y0, y1] = [this.y(from), this.y(to)];
        if (y0 === null || y1 === null) return;
        ctx.globalAlpha = grey ? STYLE.band.grey : alpha;
        ctx.fillStyle = grey ? STYLE.grey : color;
        ctx.fillRect(span.left, Math.min(y0, y1), span.right - span.left, Math.abs(y1 - y0));
      };
      ctx.save();
      band(plan.entry, plan.sl, STYLE.stop, STYLE.band.stop);
      [plan.entry, ...plan.tp].forEach((from, i, prices) => { if (i < planLines(plan).length - 1) band(from, prices[i + 1], STYLE.take, STYLE.band.take[i]); });
      ctx.restore();
    });
  }

  private drawLines(target: Target): void {
    const { plan, trigger, entry, cancelled = false } = this.frame ?? {};
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.save();
      ctx.font = FONT;
      ctx.textBaseline = "middle";
      ctx.lineWidth = 1;
      this.boxes.clear();
      if (trigger) this.drawDashed(ctx, "trigger", `Слом структуры ${this.format(trigger.price)}`, STYLE.trigger, trigger.price, this.triggerSpan(trigger));
      if (entry) this.drawDashed(ctx, "entry", `${NAME.entry} ${this.format(entry.price)}`, STYLE.entry, entry.price, this.span(entry.t));
      const span = plan && this.span(plan.entryT);
      if (plan && span) {
        ctx.globalAlpha = cancelled ? STYLE.cancelledAlpha : 1;
        for (const line of this.linesOf(plan, cancelled)) {
          ctx.strokeStyle = line.color;
          ctx.setLineDash(cancelled ? [2, 3] : []);
          stroke(ctx, line.y, span);
          this.drawLabel(ctx, line.key, line.text, line.color, span, line.labelTop);
        }
      }
      ctx.restore();
    });
  }

  private linesOf(plan: ReversalPlan, cancelled: boolean): DrawnLine[] {
    const entryY = this.y(plan.entry);
    const lines = planLines(plan);
    const ys = lines.map((line) => this.y(linePrice(plan, line)));
    if (entryY === null || !ys.every((y) => y !== null)) return [];
    const short = plan.side === "short";
    const tops = [...labelTops(entryY, ys.slice(0, 1), !short), ...labelTops(entryY, ys.slice(1), short)];
    const line = (key: DrawnLine["key"], price: number, y: number, labelTop: number): DrawnLine =>
      ({ key, price, y, labelTop, text: lineText(plan, key, this.format), color: lineColor(plan, key, cancelled) });
    return [line("entry", plan.entry, entryY, entryY - LABEL_PX / 2), ...lines.map((key, i) => line(key, linePrice(plan, key), ys[i], tops[i]))];
  }

  private drawDashed(ctx: CanvasRenderingContext2D, key: string, text: string, color: string, price: number, span: Span | null): void {
    const y = this.y(price);
    if (!span || y === null) return;
    ctx.strokeStyle = color;
    ctx.setLineDash([6, 4]);
    stroke(ctx, y, span);
    this.drawLabel(ctx, key, text, color, span, y - LABEL_PX / 2);
  }

  /** Left of the rectangle, over the candles before it; inside when there is no room. */
  private drawLabel(ctx: CanvasRenderingContext2D, key: string, text: string, color: string, { lineLeft, labelLeft }: Span, top: number): void {
    const width = ctx.measureText(text).width + 8;
    const left = labelLeft ?? lineLeft - width;
    const alpha = ctx.globalAlpha;
    ctx.globalAlpha = alpha * 0.85;
    ctx.fillStyle = "#101216";
    ctx.fillRect(left, top, width, LABEL_PX);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillText(text, left + 4, top + LABEL_PX / 2 + 0.5);
    this.boxes.set(key, { left, right: left + width, top, bottom: top + LABEL_PX });
  }
}

function lineColor(plan: ReversalPlan, key: DrawnLine["key"], cancelled: boolean): string {
  if (cancelled || isGrey(plan)) return STYLE.grey;
  return key === "entry" ? STYLE.entry : key === "sl" ? STYLE.stop : STYLE.take;
}

function stroke(ctx: CanvasRenderingContext2D, y: number, { lineLeft, right }: Span): void {
  const line = Math.round(y) + 0.5;
  ctx.beginPath();
  ctx.moveTo(lineLeft, line);
  ctx.lineTo(right, line);
  ctx.stroke();
}
