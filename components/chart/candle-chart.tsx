"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
import { fetchKlines, fetchOiHistory, fetchOiLive, fetchTickSize } from "@/lib/chart/api-client";
import { CandleFeed, type FeedStatus } from "@/lib/chart/candle-feed";
import { AggDeltaCheck, type DeltaCheck } from "@/lib/chart/agg-delta";
import { ChartPanes } from "@/lib/chart/chart-panes";
import { tfMs } from "@/lib/chart/countdown";
import type { LiveTicker } from "@/lib/chart/live-ticker";
import { OiFeed } from "@/lib/chart/oi-feed";
import { oiPeriod, type OiSource } from "@/lib/exchange/binance/open-interest";
import type { OiUnit } from "@/lib/chart/oi-series";
import { priceFormatFromTickSize } from "@/lib/chart/price-format";
import { DOWN_COLOR, priceLineState, UP_COLOR } from "@/lib/chart/price-line";
import { SeriesCache } from "@/lib/chart/series-cache";
import type { VolumeMode, VolumeUnit } from "@/lib/chart/volume-series";
import type { CvdAnchor } from "@/lib/indicators/delta";
import { formatCrosshairTime, formatTickMark } from "@/lib/chart/time-format";
import { defaultLogicalRange, firstVisibleIndex } from "@/lib/chart/viewport";
import { DEFAULTS } from "@/config/defaults";
import { OiLegend, VolumeLegend } from "@/components/chart/pane-legends";
import { browserWsManager } from "@/lib/ws/browser-manager";
import type { Candle, Settings, Side, TF } from "@/lib/types";

const COUNTDOWN_TICK_MS = 250;
// Volume projection, pane legends and pane geometry; once a second would show the tail late
const PANES_TICK_MS = 500;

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
  /** A Breakout level to draw dashed (PRD §10.4), or null. */
  levelLine?: { price: number; side: Side } | null;
  /** Where the CVD mode of the volume pane starts (PRD §8, setting `cvdAnchor`). */
  cvdAnchor?: Settings["cvdAnchor"];
}

export function CandleChart({
  symbol, tf, ticker, clockOffsetMs = 0, onStatus, onLastCandle, onData, levelLine = null, cvdAnchor = "firstVisible",
}: CandleChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const priceLineRef = useRef<IPriceLine | null>(null);
  // The forming candle of the shown series; drives the price line colour and countdown
  const formingRef = useRef<Candle | null>(null);
  const panesRef = useRef<ChartPanes | null>(null);
  // The candles the chart shows now; the volume and OI panes are drawn from them
  const shownRef = useRef<Candle[]>([]);
  const [volumeUnit, setVolumeUnit] = useState<VolumeUnit>("usdt");
  const [volumeMode, setVolumeMode] = useState<VolumeMode>("volume");
  // Tagged with the symbol and timeframe they belong to, so a switch never shows the previous one's
  const [deltaCheck, setDeltaCheck] = useState<{ key: string; check: DeltaCheck | null }>({ key: "", check: null });
  const [oiUnit, setOiUnit] = useState<OiUnit>("usdt");
  // «Сумма Binance + Bybit» by default: one exchange's OI is incomplete (PRD §8)
  const [oiSource, setOiSource] = useState<OiSource>("sum");
  // Tagged with the mode it was drawn in: right after a switch the legend shows «—», not the other mode's number
  const [volumeReadout, setVolumeReadout] = useState<{ mode: VolumeMode; value: number | null; sma: number | null }>(
    { mode: "volume", value: null, sma: null },
  );
  // aggTrade sums per candle of the shown symbol and timeframe: the cross-check of the delta (PRD §8)
  const aggCheckRef = useRef<{ key: string; check: AggDeltaCheck } | null>(null);
  // Top edges of the panes in px (comma separated), measured so the legends follow dragged separators
  const [tops, setTops] = useState("0,0,0");
  const drawVolumeRef = useRef<(full: boolean) => void>(() => {});
  const renderOiRef = useRef<() => void>(() => {});
  const clockOffsetRef = useRef(clockOffsetMs);
  const refreshPriceLineRef = useRef<() => void>(() => {});
  const callbacks = useRef({ onStatus, onLastCandle, onData });
  // Candles of the timeframes the trader just left: switching back renders them at once (PRD §5)
  const [cache] = useState(() => new SeriesCache());

  // Open interest of the shown symbol and timeframe (PRD §8); the 1m chart shows Binance's 5m series
  const oiStepMs = tfMs(oiPeriod(tf));
  // The getters below read refs and the clock, but only when the feed polls (timers), never while rendering
  /* eslint-disable react-hooks/refs, react-hooks/purity */
  const oiFeed = useMemo(
    () => new OiFeed({
      symbol, candleMs: tfMs(tf), stepMs: oiStepMs,
      fetchHistory: (endTime) => fetchOiHistory(symbol, tf, undefined, endTime, oiSource),
      fetchLive: () => fetchOiLive(symbol, undefined, oiSource),
      getPrice: () => ticker.snapshot().markPrice ?? ticker.snapshot().lastPrice ?? formingRef.current?.c ?? null,
      now: () => Date.now() + clockOffsetRef.current,
    }),
    [symbol, tf, oiStepMs, ticker, oiSource],
  );
  /* eslint-enable react-hooks/refs, react-hooks/purity */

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
      layout: { background: { color: "transparent" }, textColor: "#9aa0a6", panes: { separatorColor: "#2a2e35" } },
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
    panesRef.current = new ChartPanes(chart);
    seriesRef.current = chart.addSeries(CandlestickSeries, {
      upColor: UP_COLOR, downColor: DOWN_COLOR, wickUpColor: UP_COLOR, wickDownColor: DOWN_COLOR, borderVisible: false,
      // The native last-value line follows the kline; ours follows aggTrade and carries the countdown
      lastValueVisible: false, priceLineVisible: false,
    });
    return () => {
      chart.remove();
      chartRef.current = null;
      panesRef.current = null;
      seriesRef.current = null;
      priceLineRef.current = null;
    };
  }, []);

  useEffect(() => {
    const entry = { key: `${symbol}|${tf}`, check: new AggDeltaCheck(tfMs(tf)) };
    aggCheckRef.current = entry;
    const off = ticker.subscribeTrades((trade) => entry.check.addTrade(trade));
    return () => {
      off();
      if (aggCheckRef.current === entry) aggCheckRef.current = null;
    };
  }, [ticker, symbol, tf]);

  // Volume pane: bars, SMA20 and the projection of the forming candle, or delta, or CVD (PRD §8)
  useEffect(() => {
    const panes = panesRef.current;
    const chart = chartRef.current;
    const container = containerRef.current;
    if (!panes || !chart || !container) return;
    const timeScale = chart.timeScale();
    // i₀ of the CVD drawn now; a scroll that moves the first visible candle redraws the line from it
    let cvdFrom = -1;
    const anchorNow = (): CvdAnchor => {
      if (cvdAnchor === "utcDay") return "utcDay";
      return { from: firstVisibleIndex(timeScale.getVisibleLogicalRange(), shownRef.current.length) };
    };
    const draw = (full: boolean) => {
      const candles = shownRef.current;
      const anchor = anchorNow();
      const from = anchor === "utcDay" ? -1 : anchor.from;
      const redraw = full || (volumeMode === "cvd" && from !== cvdFrom);
      cvdFrom = from;
      panes.setVolume(candles, {
        unit: volumeUnit, tfMs: tfMs(tf), nowMs: Date.now() + clockOffsetRef.current, full: redraw, mode: volumeMode, cvdAnchor: anchor,
      });
      aggCheckRef.current?.check.addCandles(candles.slice(-3));
      container.dataset.lastT = String(candles.at(-1)?.t ?? "");
      container.dataset.volumeBars = String(candles.length);
      container.dataset.volumeUnit = volumeUnit;
      container.dataset.volumeMode = volumeMode;
      container.dataset.cvdFrom = volumeMode === "cvd" && from >= 0 ? String(from) : "";
      container.dataset.volumeLast = String(panes.volumeReadout()?.value ?? "");
    };
    drawVolumeRef.current = draw;
    // After a timeframe change the shown candles are still the old ones until the feed delivers: it draws then
    if (container.dataset.key?.endsWith(`|${tf}`)) draw(true);
    const onRange = () => {
      if (volumeMode === "cvd" && cvdAnchor === "firstVisible") draw(false);
    };
    timeScale.subscribeVisibleLogicalRangeChange(onRange);
    // The projection grows with the clock even when no trade comes; legends and pane geometry follow here too
    const timer = setInterval(() => {
      draw(false);
      const readout = panes.volumeReadout();
      const next = { mode: readout?.mode ?? volumeMode, value: readout?.value ?? null, sma: readout?.sma ?? null };
      setVolumeReadout((prev) =>
        prev.mode === next.mode && prev.value === next.value && prev.sma === next.sma ? prev : next);
      const checker = aggCheckRef.current;
      const check = checker?.check.lastCheck() ?? null;
      setDeltaCheck((prev) => (prev.key === checker?.key && prev.check === check ? prev : { key: checker?.key ?? "", check }));
      container.dataset.deltaCheck = check ? `${check.ok ? "ok" : "mismatch"}:${check.diffPct.toFixed(3)}` : "";
      setTops(panes.tops(container).map(Math.round).join(","));
      container.dataset.paneHeights = panes.heights().map(Math.round).join(",");
    }, PANES_TICK_MS);
    return () => {
      clearInterval(timer);
      timeScale.unsubscribeVisibleLogicalRangeChange(onRange);
      drawVolumeRef.current = () => {};
    };
  }, [tf, volumeUnit, volumeMode, cvdAnchor]);

  // OI pane: points of the feed laid on the candles; scrolling to the left edge of the loaded OI loads older ones
  useEffect(() => {
    const panes = panesRef.current;
    const chart = chartRef.current;
    const container = containerRef.current;
    if (!panes || !chart || !container) return;
    const candleMs = tfMs(tf);
    const loadOlderIfNeeded = () => {
      const range = chart.timeScale().getVisibleLogicalRange();
      const candles = shownRef.current;
      const oldest = oiFeed.snapshot().points[0];
      if (!range || !oldest || candles.length === 0) return;
      const left = candles[Math.min(candles.length - 1, Math.max(0, Math.floor(range.from)))];
      if (left.t < oldest.t + DEFAULTS.chart.olderTriggerBars * candleMs) void oiFeed.loadOlder();
    };
    const render = () => {
      const { points } = oiFeed.snapshot();
      panes.setOi(points, shownRef.current, { unit: oiUnit, stepMs: oiStepMs, stepped: tf === "1m" });
      container.dataset.oiPoints = String(points.length);
      const last = points.at(-1);
      container.dataset.oiLast = last ? String(oiUnit === "usdt" ? last.oiUsdt : last.oi) : "";
      container.dataset.oiLastTime = last ? String(last.t) : "";
      loadOlderIfNeeded();
    };
    renderOiRef.current = render;
    render();
    const off = oiFeed.subscribe(render);
    chart.timeScale().subscribeVisibleLogicalRangeChange(loadOlderIfNeeded);
    return () => {
      off();
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(loadOlderIfNeeded);
      renderOiRef.current = () => {};
      panes.clearOi();
    };
  }, [oiFeed, oiUnit, oiStepMs, tf]);

  useEffect(() => {
    oiFeed.start();
    return () => oiFeed.stop();
  }, [oiFeed]);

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

  // Breakout level (PRD §10.4): a dashed horizontal line at H_N (long) or L_N (short)
  const levelPrice = levelLine?.price ?? null;
  const levelSide = levelLine?.side ?? null;
  useEffect(() => {
    const series = seriesRef.current;
    const container = containerRef.current;
    if (!series || !container || levelPrice === null || levelSide === null) return;
    const line = series.createPriceLine({
      price: levelPrice, color: levelSide === "long" ? UP_COLOR : DOWN_COLOR, lineWidth: 1, lineStyle: LineStyle.Dashed,
      axisLabelVisible: true, title: levelSide === "long" ? "пробой H" : "пробой L",
    });
    // Read by the e2e tests: the line itself is drawn on the canvas
    container.dataset.level = String(levelPrice);
    return () => {
      seriesRef.current?.removePriceLine(line);
      delete container.dataset.level;
    };
  }, [levelPrice, levelSide]);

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
      shownRef.current = candles;
      drawVolumeRef.current(true);
      renderOiRef.current();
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
      shownRef.current = [];
      drawVolumeRef.current(true);
      renderOiRef.current();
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
        shownRef.current = feed.candles() ?? shownRef.current;
        drawVolumeRef.current(false);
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

  const [, volumeTop = 0, oiTop = 0] = tops.split(",").map(Number);
  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" data-testid="candle-chart" />
      <VolumeLegend
        top={volumeTop} mode={volumeMode} onModeChange={setVolumeMode} unit={volumeUnit} onUnitChange={setVolumeUnit}
        value={volumeReadout.mode === volumeMode ? volumeReadout.value : null}
        sma={volumeReadout.mode === volumeMode ? volumeReadout.sma : null}
        cvdAnchor={cvdAnchor} check={deltaCheck.key === `${symbol}|${tf}` ? deltaCheck.check : null}
      />
      <OiLegend
        top={oiTop} feed={oiFeed} unit={oiUnit} onUnitChange={setOiUnit} source={oiSource} onSourceChange={setOiSource}
        candleMs={tfMs(tf)} stepMs={oiStepMs}
      />
    </div>
  );
}
