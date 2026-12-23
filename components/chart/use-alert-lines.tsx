import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { AlertEditor } from "@/components/alerts/alert-editor";
import type { AlertLinesPrimitive } from "@/lib/alerts/lines-primitive";
import type { UseAlerts } from "@/lib/alerts/use-alerts";
import { markDismissPress } from "@/lib/chart/dismiss-press";
import { isEditableTarget } from "@/lib/chart/hotkeys";
import { plainPrice } from "@/lib/chart/price-format";
import type { TF } from "@/lib/types";

/** The pointer has to move this far before a press on a line is a drag and not a click. */
const DRAG_PX = 3;

export interface AlertLinesOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<"Candlestick"> | null>;
  linesRef: RefObject<AlertLinesPrimitive | null>;
  symbol: string;
  tf: TF;
  alerts: UseAlerts | undefined;
  /** Rounds a price to the symbol's tick. */
  round: (price: number) => number;
  /** A press here is not for the alerts: it drags a line of the Trade Plan, or sets the stop of the manual calculator. */
  covered: (x: number, y: number) => boolean;
}

/** Open over the chart: «Алерт здесь» at a right click, or the menu of an alert. */
type Overlay = { kind: "create"; symbol: string; x: number; y: number; price: number } | { kind: "edit"; symbol: string; id: string; y: number };

/**
 * The Price Alerts on the chart (PRD §13.4): `A` or a right click creates one, its line is dragged to another price, a
 * click on the line opens its menu. Returns what stands over the canvas.
 */
export function useAlertLines({ containerRef, chartRef, seriesRef, linesRef, symbol, tf, alerts, round, covered }: AlertLinesOptions): ReactNode {
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ alerts, round, covered });
  useEffect(() => { latest.current = { alerts, round, covered }; });

  const items = alerts?.items;
  useEffect(() => {
    linesRef.current?.setAlerts(items ?? []);
    // Read by the e2e tests: the lines themselves are drawn on the canvas
    if (containerRef.current) {
      containerRef.current.dataset.alerts = (items ?? [])
        .map((a) => `${a.price}:${a.kind}:${a.tf ?? a.trigger}${a.repeat ? ":repeat" : ""}`).join(" ");
    }
  }, [items, linesRef, containerRef]);

  const enabled = alerts !== undefined;
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !enabled) return;
    let pointer: { x: number; y: number } | null = null;
    let endDrag: (() => void) | null = null;

    const pointOf = (e: MouseEvent) => {
      const box = el.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const paneHeight = () => chartRef.current?.panes()[0]?.getHeight() ?? 0;
    const inPane = ({ x, y }: { x: number; y: number }) => x >= 0 && y >= 0 && y < paneHeight() && x < (chartRef.current?.timeScale().width() ?? 0);
    /** The price at this height of the main pane; null without candles. */
    const priceAt = (y: number): number | null => {
      const raw = seriesRef.current?.coordinateToPrice(y) ?? null;
      const price = raw === null ? 0 : latest.current.round(raw);
      return price > 0 ? price : null;
    };

    const onMove = (e: MouseEvent) => { pointer = pointOf(e); };
    const onLeave = () => { pointer = null; };

    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return;
      const from = pointOf(e);
      const alert = inPane(from) && !latest.current.covered(from.x, from.y) ? linesRef.current?.at(from.y) : null;
      if (!alert) return;
      // the chart under it must not pan
      e.stopPropagation();
      e.preventDefault();
      let price: number | null = null;
      const onDrag = (move: MouseEvent) => {
        const { y } = pointOf(move);
        if (price === null && Math.abs(y - from.y) < DRAG_PX) return;
        const next = priceAt(Math.min(Math.max(y, 0), paneHeight() - 1));
        if (next === null) return;
        price = next;
        setOverlay(null);
        linesRef.current?.setDragged({ id: alert.id, price });
      };
      const onUp = () => {
        endDrag?.();
        if (price === null) setOverlay({ kind: "edit", symbol, id: alert.id, y: from.y });
        else if (price !== alert.price) latest.current.alerts?.change(alert.id, { price });
      };
      const onEscape = (key: KeyboardEvent) => {
        if (key.key !== "Escape") return;
        key.stopPropagation();
        endDrag?.();
      };
      endDrag = () => {
        endDrag = null;
        window.removeEventListener("mousemove", onDrag);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("keydown", onEscape, true);
        linesRef.current?.setDragged(null);
      };
      window.addEventListener("mousemove", onDrag);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("keydown", onEscape, true);
    };

    const onContextMenu = (e: MouseEvent) => {
      const at = pointOf(e);
      const price = inPane(at) ? priceAt(at.y) : null;
      if (price === null) return;
      e.preventDefault();
      const alert = linesRef.current?.at(at.y);
      setOverlay(alert ? { kind: "edit", symbol, id: alert.id, y: at.y } : { kind: "create", symbol, ...at, price });
    };

    // `A`: an alert at the cursor's price (PRD §4)
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyA" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      const price = pointer && inPane(pointer) ? priceAt(pointer.y) : null;
      if (price === null) return;
      e.preventDefault();
      latest.current.alerts?.create(price);
    };

    el.addEventListener("mousemove", onMove);
    el.addEventListener("mouseleave", onLeave);
    el.addEventListener("mousedown", onDown, true);
    el.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      endDrag?.();
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("mouseleave", onLeave);
      el.removeEventListener("mousedown", onDown, true);
      el.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [containerRef, chartRef, seriesRef, linesRef, symbol, enabled]);

  // null when nothing is drawn: another symbol was opened, or the alert is gone
  const shown = overlay?.symbol === symbol ? overlay : null;
  const edited = shown?.kind === "edit" ? alerts?.items.find((a) => a.id === shown.id) : undefined;
  const open = shown?.kind === "edit" && !edited ? null : shown;

  // Esc or a press anywhere else closes what is open
  const isOpen = open !== null;
  useEffect(() => {
    if (!isOpen) return;
    // first, and alone: the calculator and an open panel stay
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOverlay(null);
    };
    const onDown = (e: MouseEvent) => { 
      if (overlayRef.current?.contains(e.target as Node)) return;
      markDismissPress(e);
      setOverlay(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [isOpen]);

  if (!alerts) return null;
  return (
    <>
      {alerts.error !== null && (
        <p role="alert" className="absolute left-1/2 top-2 z-20 -translate-x-1/2 rounded border border-red-500 bg-background px-2 py-1 text-xs text-red-500" data-testid="alert-error">
          Алерт, не сохранено: {alerts.error}
        </p>
      )}
      <div ref={overlayRef} className="contents">
        {open?.kind === "create" && (
          <button
            type="button" className="absolute z-20 rounded-md border border-border bg-background px-3 py-1.5 text-xs shadow-lg hover:bg-accent"
            style={{ left: open.x, top: open.y }} data-testid="alert-here"
            onClick={() => { alerts.create(open.price); setOverlay(null); }}
          >
            Алерт здесь · {plainPrice(open.price)}
          </button>
        )}
        {open?.kind === "edit" && edited && (
          <AlertEditor
            alert={edited} chartTf={tf} y={open.y} onChange={(change) => alerts.change(edited.id, change)}
            onRemove={() => { alerts.remove(edited.id); setOverlay(null); }} onClose={() => setOverlay(null)}
          />
        )}
      </div>
    </>
  );
}
