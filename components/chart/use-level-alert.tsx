import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import type { IChartApi, ISeriesApi, MouseEventParams, Time } from "lightweight-charts";
import { AlertButton } from "@/components/alerts/alert-button";
import { LevelHoverStore } from "@/lib/alerts/levels";
import type { UseAlerts } from "@/lib/alerts/use-alerts";
import { levelAt, type ChartLevel } from "@/lib/chart/chart-level";
import type { TF } from "@/lib/types";

/** The levels can move without the pointer: at a candle close, or with the price scale. */
const RECHECK_MS = 200;
/** From the pointer to the button, along the line. */
const GAP_PX = 12;
/** A press this soon after the button's click is the second half of a double click, not one on the new alert's line. */
const DOUBLE_CLICK_MS = 400;

export interface LevelAlertOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<"Candlestick"> | null>;
  symbol: string;
  tf: TF;
  alerts: UseAlerts | undefined;
  /** Width of the order book strip along the right edge: it has its own tooltip. */
  reservedPx: number;
  /** The levels drawn in the main pane. */
  levels: () => ChartLevel[];
}

/**
 * «Алерт» beside a Fib level, a period level, an edge of an HTF Zone or a line of the Trade Plan (PRD §13.4), once the pointer rests on it.
 * Returns the button.
 */
export function useLevelAlert({ containerRef, chartRef, seriesRef, symbol, tf, alerts, reservedPx, levels }: LevelAlertOptions): ReactNode {
  const [store] = useState(() => new LevelHoverStore());
  const buttonRef = useRef<HTMLDivElement>(null);
  /** `timeStamp` of the last click on the button. */
  const createdAt = useRef(-Infinity);
  const latest = useRef({ alerts, reservedPx, levels });
  useEffect(() => { latest.current = { alerts, reservedPx, levels }; });

  const enabled = alerts !== undefined;
  useEffect(() => {
    const chart = chartRef.current;
    const container = containerRef.current;
    if (!chart || !container || !enabled) return;
    const toY = (price: number) => seriesRef.current?.priceToCoordinate(price) ?? null;
    // the levels that have no alert yet
    const free = () => latest.current.levels().filter((l) => !latest.current.alerts?.taken.has(l.price));
    // the chart is being panned, or an alert dragged
    let pressed = false;
    const onMove = ({ point, paneIndex }: MouseEventParams<Time>) => {
      const onLevels = point && paneIndex === 0 && !pressed && point.x < chart.timeScale().width() - latest.current.reservedPx;
      const level = onLevels ? levelAt(free(), point, toY) : null;
      const y = level && toY(level.price);
      store.over(point && level && y !== null ? { key: level.key, label: level.label, price: level.price, x: point.x, y, toLeft: point.x > container.clientWidth / 2 } : null);
    };
    const onDown = (e: MouseEvent) => {
      if (buttonRef.current?.contains(e.target as Node)) return;
      if (e.timeStamp - createdAt.current < DOUBLE_CLICK_MS) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      pressed = true;
      store.clear();
    };
    const onUp = () => { pressed = false; };
    // a native drag (a favourite in the asset list) or a context menu swallows the `mouseup`
    const onMouseMove = (e: MouseEvent) => { pressed = e.buttons !== 0; };
    const timer = setInterval(() => {
      if (store.get()) store.recheck(free(), toY);
    }, RECHECK_MS);
    chart.subscribeCrosshairMove(onMove);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("mouseup", onUp, true);
    window.addEventListener("mousemove", onMouseMove, true);
    return () => {
      clearInterval(timer);
      chart.unsubscribeCrosshairMove(onMove);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("mouseup", onUp, true);
      window.removeEventListener("mousemove", onMouseMove, true);
      store.clear();
    };
  }, [containerRef, chartRef, seriesRef, store, symbol, tf, enabled]);

  const hover = useSyncExternalStore(store.subscribe, store.get, () => null);
  if (!hover || !alerts) return null;
  const side = hover.toLeft ? { right: `calc(100% - ${hover.x - GAP_PX}px)` } : { left: hover.x + GAP_PX };
  return (
    <div
      ref={buttonRef} className="absolute z-10 -translate-y-1/2" style={{ ...side, top: hover.y }}
      onMouseEnter={() => store.hold(true)} onMouseLeave={() => store.hold(false)}
    >
      <AlertButton price={hover.price} label={hover.label} alerts={alerts} onCreated={(at) => { createdAt.current = at; store.clear(); }} testId="level-alert" />
    </div>
  );
}
