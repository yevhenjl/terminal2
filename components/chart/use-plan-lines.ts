import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { tfMs } from "@/lib/chart/countdown";
import type { EndedPlan } from "@/lib/reversal/events";
import { dragLine, linePrice, planLines, sameLevels, takeToDrag, type ChartPlan, type PlanEdits, type PlanLine } from "@/lib/reversal/plan-lines";
import { isGrey, type PlanPrimitive } from "@/lib/reversal/plan-primitive";
import type { TF } from "@/lib/types";

/** The pointer has to move this far before a press on a line is a drag. */
const DRAG_PX = 3;

/** The Reversal Setup of the chart's symbol, as the server sent it, or what stands in its place while the manual calculator is on. */
export interface ChartReversal {
  row: ChartPlan | null;
  /** The symbol's plan that ended in the last minutes: drawn like a cancelled one while the Setup of now draws nothing. */
  ended: EndedPlan | null;
  /** The entry of the manual calculator while it waits for the stop. */
  entry?: { symbol: string; price: number; t: number } | null;
  /** The plan is drawn (key `X`). */
  show: boolean;
  edits: PlanEdits;
}

export interface PlanLinesOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<"Candlestick"> | null>;
  planRef: RefObject<PlanPrimitive | null>;
  symbol: string;
  tf: TF;
  reversal: ChartReversal | undefined;
  tickSizeOf: (symbol: string) => string;
}

/**
 * The Trade Plan on the chart (PRD §10.7): draws what the server sent, and lets the trader drag the stop and the takes;
 * R:R and the size follow at once. Returns whether a press at this point of the main pane is on a line of the plan.
 */
export function usePlanLines({ containerRef, chartRef, seriesRef, planRef, symbol, tf, reversal, tickSizeOf }: PlanLinesOptions): (x: number, y: number) => boolean {
  const row = reversal?.show && reversal.row?.symbol === symbol ? reversal.row : null;
  const ended = reversal?.show && reversal.ended?.symbol === symbol ? reversal.ended : null;
  const edits = reversal?.edits;
  const entry = reversal?.entry?.symbol === symbol ? reversal.entry : null;

  useEffect(() => {
    const draw = () => {
      const own = row && edits && (row.state === "trigger" || row.state === "cancelled") ? edits.apply(row) : null;
      const trigger = row?.state === "exhaustion" && row.level !== null ? { price: row.level, fromT: row.b.t } : null;
      const past = !own && !trigger && ended && edits ? edits.apply(ended) : null;
      const plan = own ?? past;
      const cancelled = past !== null || row?.state === "cancelled";
      planRef.current?.setFrame(plan || trigger || entry ? { plan, cancelled, trigger, entry, manual: row?.manual, candleMs: tfMs(tf) } : null);
      // Read by the e2e tests: the plan itself is drawn on the canvas
      if (!containerRef.current) return;
      containerRef.current.dataset.plan = plan
        ? `${plan.side} ${[plan.entry, plan.sl, ...plan.tp.slice(0, planLines(plan).length - 1)].join(" ")}${past ? " ended" : cancelled ? " cancelled" : isGrey(plan) ? " grey" : ""}` : "";
      containerRef.current.dataset.planTrigger = trigger ? String(trigger.price) : "";
      containerRef.current.dataset.planEntry = entry ? String(entry.price) : "";
    };
    draw();
    return edits?.subscribe(draw);
  }, [row, ended, edits, entry, tf, planRef, containerRef]);

  const latest = useRef({ row, edits, tickSizeOf });
  useEffect(() => { latest.current = { row, edits, tickSizeOf }; });
  const id = row?.state === "trigger" ? row.id : null;
  useEffect(() => {
    const el = containerRef.current;
    if (!el || id === null) return;
    let endDrag: (() => void) | null = null;
    const pointOf = (e: MouseEvent) => {
      const box = el.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const paneHeight = () => chartRef.current?.panes()[0]?.getHeight() ?? 0;

    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return;
      const { edits: store, tickSizeOf: tickOf } = latest.current;
      const { x, y } = pointOf(e);
      const pressed = y >= 0 && y < paneHeight() ? planRef.current?.lineAt(x, y) : null;
      if (!pressed || !store) return;
      // the chart under it must not pan
      e.stopPropagation();
      e.preventDefault();
      const before = store.get(id);
      // from the line itself, not from where in its label it was taken
      const plan = store.apply(latest.current.row!)!;
      const lineY = seriesRef.current?.priceToCoordinate(linePrice(plan, pressed)) ?? y;
      let line: PlanLine | null = null;
      planRef.current?.holdScale(true);
      const onDrag = (move: MouseEvent) => {
        // the release was lost: to a menu, a dialog or another window
        if ((move.buttons & 1) === 0) return endDrag?.();
        const dy = pointOf(move).y - y;
        if (line === null) {
          if (Math.abs(dy) < DRAG_PX) return;
          line = takeToDrag(plan, pressed, dy < 0 === (plan.side === "long"));
        }
        const at = lineY + dy;
        const price = seriesRef.current?.coordinateToPrice(Math.min(Math.max(at, 0), paneHeight() - 1)) ?? null;
        const now = latest.current.row;
        const current = now && store.apply(now);
        if (price === null || !now?.plan || !current) return;
        const next = dragLine(current, line, price, tickOf(now.symbol));
        if (!sameLevels(next, current)) store.set(id, sameLevels(next, now.plan) ? null : next);
      };
      const onEscape = (key: KeyboardEvent) => {
        if (key.key !== "Escape") return;
        // only the drag ends: not the calculator, nor an open panel
        key.stopPropagation();
        endDrag?.();
        store.set(id, before);
      };
      const onUp = () => endDrag?.();
      endDrag = () => {
        endDrag = null;
        window.removeEventListener("mousemove", onDrag);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("keydown", onEscape, true);
        planRef.current?.holdScale(false);
      };
      window.addEventListener("mousemove", onDrag);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("keydown", onEscape, true);
    };
    el.addEventListener("mousedown", onDown, true);
    return () => {
      endDrag?.();
      el.removeEventListener("mousedown", onDown, true);
    };
  }, [containerRef, chartRef, seriesRef, planRef, id]);

  return useCallback((x: number, y: number) => (planRef.current?.lineAt(x, y) ?? null) !== null, [planRef]);
}
