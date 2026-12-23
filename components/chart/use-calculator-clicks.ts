import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { tfMs } from "@/lib/chart/countdown";
import { isDismissPress } from "@/lib/chart/dismiss-press";
import { roundToTick } from "@/lib/fib/levels";
import { entryTime } from "@/lib/reversal/calculator";
import type { Candle, TF } from "@/lib/types";

/** A press that moves this far pans the chart and is not a click. */
const DRAG_PX = 3;

/** The manual position calculator as the chart needs it (PRD §4, §10.7). */
export interface ChartCalculator {
  /** The next click sets the stop. */
  armed: boolean;
  /** `Shift+click`: the entry at the pointer's price; `t` is when its candle closed, or now. */
  onEntry: (entry: { symbol: string; price: number; t: number; tickSize: string }) => void;
  onStop: (price: number) => void;
}

export interface CalculatorClicksOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<"Candlestick"> | null>;
  symbol: string;
  tf: TF;
  calculator: ChartCalculator | undefined;
  /** The shown candles of this symbol and timeframe; empty while they are loading. */
  candles: () => readonly Candle[];
  tickSizeOf: (symbol: string) => string;
  /** Exchange time, ms. */
  now: () => number;
}

/**
 * `Shift+click` on the main pane sets the entry of the calculator, the next click its stop. Not with the chart's own click
 * event: that one swallows a click within half a second of another, and the two of the calculator come one after the other.
 * Returns whether the next press belongs to the calculator.
 */
export function useCalculatorClicks({ containerRef, chartRef, seriesRef, symbol, tf, calculator, candles, tickSizeOf, now }: CalculatorClicksOptions): () => boolean {
  const latest = useRef({ calculator, candles, tickSizeOf, now });
  useEffect(() => { latest.current = { calculator, candles, tickSizeOf, now }; });

  const enabled = calculator !== undefined;
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !enabled) return;
    let endPress: (() => void) | null = null;
    const pointOf = (e: MouseEvent) => {
      const box = el.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };

    const click = (x: number, y: number, shift: boolean) => {
      const { calculator: target, candles: shown, tickSizeOf: tickOf, now: clock } = latest.current;
      const raw = seriesRef.current?.coordinateToPrice(y) ?? null;
      const tickSize = tickOf(symbol);
      const price = raw === null ? 0 : roundToTick(raw, tickSize);
      if (!target || price <= 0) return;
      if (!shift) {
        if (target.armed) target.onStop(price);
        return;
      }
      const bars = shown();
      const logical = chartRef.current?.timeScale().coordinateToLogical(x) ?? null;
      if (logical === null || bars.length === 0) return;
      // right of the last candle it is the last one: an entry now
      const candle = bars[Math.min(Math.max(Math.round(logical), 0), bars.length - 1)];
      target.onEntry({ symbol, price, t: entryTime(candle.t, tfMs(tf), clock()), tickSize });
    };

    const onDown = (e: MouseEvent) => {
      endPress?.();
      const { shiftKey } = e;
      if (e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || (!shiftKey && (!latest.current.calculator?.armed || isDismissPress(e)))) return;
      const from = pointOf(e);
      const chart = chartRef.current;
      if (!chart || from.y < 0 || from.y >= (chart.panes()[0]?.getHeight() ?? 0) || from.x < 0 || from.x >= chart.timeScale().width()) return;
      if (shiftKey) {
        // or the browser selects the text between here and the last click; the focus is let go as by any other press
        e.preventDefault();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }
      let moved = false;
      const onMove = (move: MouseEvent) => {
        const { x, y } = pointOf(move);
        moved ||= Math.abs(x - from.x) >= DRAG_PX || Math.abs(y - from.y) >= DRAG_PX;
      };
      const onUp = (up: MouseEvent) => {
        if (up.button !== 0) return;
        onMove(up);
        endPress?.();
        if (!moved) click(from.x, from.y, shiftKey);
      };
      endPress = () => {
        endPress = null;
        window.removeEventListener("mousemove", onMove, true);
        window.removeEventListener("mouseup", onUp, true);
      };
      window.addEventListener("mousemove", onMove, true);
      window.addEventListener("mouseup", onUp, true);
    };
    el.addEventListener("mousedown", onDown, true);
    return () => {
      endPress?.();
      el.removeEventListener("mousedown", onDown, true);
    };
  }, [containerRef, chartRef, seriesRef, symbol, tf, enabled]);

  return useCallback(() => latest.current.calculator?.armed ?? false, []);
}
