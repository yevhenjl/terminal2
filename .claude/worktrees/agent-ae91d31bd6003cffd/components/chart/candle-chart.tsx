"use client";

import { useEffect, useRef } from "react";
import {
  CandlestickSeries,
  createChart,
  TickMarkType,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { fetchKlines, fetchTickSize } from "@/lib/chart/api-client";
import { CandleFeed, type FeedStatus } from "@/lib/chart/candle-feed";
import { priceFormatFromTickSize } from "@/lib/chart/price-format";
import { formatCrosshairTime, formatTickMark } from "@/lib/chart/time-format";
import { defaultLogicalRange } from "@/lib/chart/viewport";
import { DEFAULTS } from "@/config/defaults";
import { browserWsManager } from "@/lib/ws/browser-manager";
import type { Candle, TF } from "@/lib/types";

const UP = "#26a69a";
const DOWN = "#ef5350";

// Data stays UTC seconds; only the labels are local
const toBar = (c: Candle): CandlestickData<UTCTimestamp> => ({
  time: (c.t / 1000) as UTCTimestamp, open: c.o, high: c.h, low: c.l, close: c.c,
});

export interface CandleChartProps {
  symbol: string;
  tf: TF;
  onStatus?: (status: FeedStatus) => void;
  onLastCandle?: (candle: Candle) => void;
  /** Called with the arrival time of every live kline event. */
  onData?: (at: number) => void;
}

export function CandleChart({ symbol, tf, onStatus, onLastCandle, onData }: CandleChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const callbacks = useRef({ onStatus, onLastCandle, onData });

  useEffect(() => {
    callbacks.current = { onStatus, onLastCandle, onData };
  });

  // One chart instance for the lifetime of the component; attribution logo stays on (PRD §0)
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const chart = createChart(container, {
      autoSize: true,
      layout: { background: { color: "transparent" }, textColor: "#9aa0a6" },
      grid: { vertLines: { color: "#1f2328" }, horzLines: { color: "#1f2328" } },
      rightPriceScale: { borderColor: "#2a2e35" },
      timeScale: {
        borderColor: "#2a2e35", timeVisible: true, rightOffset: DEFAULTS.chart.rightOffsetBars,
        tickMarkFormatter: (time: Time, type: TickMarkType) =>
          formatTickMark(time as number, type === TickMarkType.Year || type === TickMarkType.Month || type === TickMarkType.DayOfMonth),
      },
      localization: { timeFormatter: (time: Time) => formatCrosshairTime(time as number) },
    });
    chartRef.current = chart;
    seriesRef.current = chart.addSeries(CandlestickSeries, {
      upColor: UP, downColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, borderVisible: false,
    });
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  // tickSize of the symbol drives the price axis precision; a stale answer is aborted on symbol change
  useEffect(() => {
    const controller = new AbortController();
    fetchTickSize(symbol, controller.signal)
      .then((tickSize) => {
        if (tickSize === null) throw new Error(`${symbol} is not in the symbol universe`);
        seriesRef.current?.applyOptions({ priceFormat: priceFormatFromTickSize(tickSize) });
      })
      .catch((error: unknown) => {
        // Without a tickSize the axis keeps lightweight-charts' default precision
        if (!controller.signal.aborted) console.warn(`tickSize of ${symbol} unavailable:`, error);
      });
    return () => controller.abort();
  }, [symbol]);

  // Candle feed: subscribe, buffer, load history, merge, then go live
  useEffect(() => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;
    const controller = new AbortController();
    series.setData([]);
    const feed = new CandleFeed({
      symbol, tf,
      stream: browserWsManager(),
      fetchHistory: (limit) => fetchKlines(symbol, tf, limit, controller.signal),
      onSnapshot: (candles) => {
        series.setData(candles.map(toBar));
        chart.timeScale().setVisibleLogicalRange(defaultLogicalRange(candles.length));
        const last = candles[candles.length - 1];
        if (last) callbacks.current.onLastCandle?.(last);
      },
      // Gap repair after a reconnect: new data, but the trader's zoom and scroll stay as they are
      onRepair: (candles) => series.setData(candles.map(toBar)),
      onData: (at) => callbacks.current.onData?.(at),
      onUpdate: (candle) => {
        series.update(toBar(candle));
        callbacks.current.onLastCandle?.(candle);
      },
      onStatus: (status) => callbacks.current.onStatus?.(status),
    });
    feed.start();
    return () => {
      controller.abort();
      feed.stop();
    };
  }, [symbol, tf]);

  return <div ref={containerRef} className="h-full w-full" data-testid="candle-chart" />;
}
