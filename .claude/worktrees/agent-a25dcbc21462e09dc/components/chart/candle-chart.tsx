"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  createChart,
  TickMarkType,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
} from "lightweight-charts";
import { toBar } from "@/lib/chart/bars";
import { fetchKlines, fetchTickSize } from "@/lib/chart/api-client";
import { CandleFeed, type FeedStatus } from "@/lib/chart/candle-feed";
import { tfMs } from "@/lib/chart/countdown";
import type { LiveTicker } from "@/lib/chart/live-ticker";
import { priceFormatFromTickSize } from "@/lib/chart/price-format";
import { DOWN_COLOR, priceLineState, UP_COLOR } from "@/lib/chart/price-line";
import { SeriesCache } from "@/lib/chart/series-cache";
import { formatCrosshairTime, formatTickMark } from "@/lib/chart/time-format";
import { defaultLogicalRange } from "@/lib/chart/viewport";
import { DEFAULTS } from "@/config/defaults";
import { browserWsManager } from "@/lib/ws/browser-manager";
import type { Candle, TF } from "@/lib/types";

const COUNTDOWN_TICK_MS = 250;

export interface CandleChartProps {
  symbol: string;
  tf: TF;
  /** Source of the last trade price for the price line (`@aggTrade`). */
  ticker: LiveTicker;
  /** Exchange clock minus ours in ms, for the candle-close countdown. */
  clockOffsetMs?: number;
  onStatus?: (status: FeedStatus) => void;
  onLastCandle?: (candle: Candle) => void;
  /** Called with the arrival time of every live kline event. */
  onData?: (at: number) => void;
}

export function CandleChart({ symbol, tf, ticker, clockOffsetMs = 0, onStatus, onLastCandle, onData }: CandleChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const priceLineRef = useRef<IPriceLine | null>(null);
  // The forming candle of the shown series; drives the price line colour and countdown
  const formingRef = useRef<Candle | null>(null);
  const clockOffsetRef = useRef(clockOffsetMs);
  const refreshPriceLineRef = useRef<() => void>(() => {});
  const callbacks = useRef({ onStatus, onLastCandle, onData });
  // Candles of the timeframes the trader just left: switching back renders them at once (PRD §5)
  const [cache] = useState(() => new SeriesCache());

  useEffect(() => {
    callbacks.current = { onStatus, onLastCandle, onData };
    clockOffsetRef.current = clockOffsetMs;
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
      upColor: UP_COLOR, downColor: DOWN_COLOR, wickUpColor: UP_COLOR, wickDownColor: DOWN_COLOR, borderVisible: false,
      // The native last-value line follows the kline; ours follows aggTrade and carries the countdown
      lastValueVisible: false, priceLineVisible: false,
    });
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      priceLineRef.current = null;
    };
  }, []);

  // Price line: positioned by the last trade, labelled with the countdown to the candle close
  useEffect(() => {
    const series = seriesRef.current;
    const container = containerRef.current;
    if (!series || !container) return;
    const refresh = () => {
      const state = priceLineState({
        price: ticker.snapshot().lastPrice, candle: formingRef.current, tf, now: Date.now(), offsetMs: clockOffsetRef.current,
      });
      // Read by the e2e tests: the line itself is drawn on the canvas
      container.dataset.priceLine = state ? String(state.price) : "";
      container.dataset.countdown = state?.title ?? "";
      if (!state) {
        if (priceLineRef.current) series.removePriceLine(priceLineRef.current);
        priceLineRef.current = null;
        return;
      }
      const options = { price: state.price, color: state.color, title: state.title };
      if (priceLineRef.current) priceLineRef.current.applyOptions(options);
      else {
        priceLineRef.current = series.createPriceLine({
          ...options, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true,
        });
      }
    };
    refreshPriceLineRef.current = refresh;
    refresh();
    const offTicker = ticker.subscribe(refresh);
    const timer = setInterval(refresh, COUNTDOWN_TICK_MS);
    return () => {
      offTicker();
      clearInterval(timer);
      refreshPriceLineRef.current = () => {};
    };
  }, [ticker, tf]);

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

  // Candle feed: subscribe, buffer, load history, merge, then go live. A change of symbol or timeframe
  // only swaps the kline stream on the shared socket (UNSUBSCRIBE + SUBSCRIBE), never opens a new one.
  useEffect(() => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    const container = containerRef.current;
    if (!series || !chart || !container) return;
    const controller = new AbortController();
    const timeScale = chart.timeScale();
    const show = (candles: Candle[], source: "cache" | "network") => {
      series.setData(candles.map(toBar));
      container.dataset.bars = String(candles.length);
      container.dataset.key = `${symbol}|${tf}`;
      container.dataset.source = source;
    };
    const setForming = (candle: Candle | undefined) => {
      formingRef.current = candle ?? null;
      refreshPriceLineRef.current();
    };

    // Instant switch: the cached series is drawn at once, fresh data replaces it when the history arrives
    const seed = cache.get(symbol, tf);
    if (seed) {
      show(seed, "cache");
      timeScale.setVisibleLogicalRange(defaultLogicalRange(seed.length));
      // A cached candle that has closed since is no longer the forming one: no countdown until fresh data arrives
      const last = seed.at(-1);
      setForming(last && Date.now() + clockOffsetRef.current < last.t + tfMs(tf) ? last : undefined);
    } else {
      series.setData([]);
      container.dataset.bars = "0";
      container.dataset.key = "";
      setForming(undefined);
    }

    const feed = new CandleFeed({
      symbol, tf,
      stream: browserWsManager(),
      fetchHistory: (limit, endTime) => fetchKlines(symbol, tf, limit, controller.signal, endTime),
      onSnapshot: (candles) => {
        show(candles, "network");
        timeScale.setVisibleLogicalRange(defaultLogicalRange(candles.length));
        const last = candles[candles.length - 1];
        setForming(last);
        if (last) callbacks.current.onLastCandle?.(last);
      },
      // Gap repair after a reconnect: new data, but the trader's zoom and scroll stay as they are
      onRepair: (candles) => {
        show(candles, "network");
        setForming(candles.at(-1));
      },
      // Older candles go in front: shift the view by their number so the picture does not jump
      onOlder: (candles, added) => {
        const range = timeScale.getVisibleLogicalRange();
        show(candles, "network");
        if (range) timeScale.setVisibleLogicalRange({ from: range.from + added, to: range.to + added });
      },
      onData: (at) => callbacks.current.onData?.(at),
      onUpdate: (candle) => {
        series.update(toBar(candle));
        container.dataset.bars = String(feed.candles()?.length ?? 0);
        setForming(candle);
        callbacks.current.onLastCandle?.(candle);
      },
      onStatus: (status) => callbacks.current.onStatus?.(status),
    });
    // Scrolling near the left edge pages in older history (PRD §5 step 5)
    const onRange = (range: { from: number } | null) => {
      if (range && range.from < DEFAULTS.chart.olderTriggerBars) void feed.loadOlder();
    };
    timeScale.subscribeVisibleLogicalRangeChange(onRange);
    feed.start();
    return () => {
      timeScale.unsubscribeVisibleLogicalRangeChange(onRange);
      const candles = feed.candles();
      if (candles) cache.put(symbol, tf, candles);
      controller.abort();
      feed.stop();
    };
  }, [symbol, tf, cache]);

  return <div ref={containerRef} className="h-full w-full" data-testid="candle-chart" />;
}
