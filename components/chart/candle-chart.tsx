"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  CandlestickSeries,
  createChart,
  createSeriesMarkers,
  TickMarkType,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type MouseEventParams,
  type Time,
} from "lightweight-charts";
import { toBar } from "@/lib/chart/bars";
import { fetchKlines, fetchOiHistory, fetchOiLive } from "@/lib/chart/api-client";
import { CandleFeed, type FeedStatus } from "@/lib/chart/candle-feed";
import { AggDeltaCheck, type DeltaCheck } from "@/lib/chart/agg-delta";
import { ChartPanes } from "@/lib/chart/chart-panes";
import { tfMs } from "@/lib/chart/countdown";
import type { LiveTicker } from "@/lib/chart/live-ticker";
import { OiFeed } from "@/lib/chart/oi-feed";
import { oiPeriod, type OiSource } from "@/lib/exchange/binance/open-interest";
import type { OiUnit } from "@/lib/chart/oi-series";
import { priceFormatFromTickSize } from "@/lib/chart/price-format";
import { loadTickSize } from "@/lib/chart/tick-size";
import { DOWN_COLOR, priceLineState, UP_COLOR } from "@/lib/chart/price-line";
import { SeriesCache } from "@/lib/chart/series-cache";
import type { VolumeMode, VolumeUnit } from "@/lib/chart/volume-series";
import type { CvdAnchor } from "@/lib/indicators/delta";
import { formatCrosshairTime, formatTickMark } from "@/lib/chart/time-format";
import { defaultLogicalRange, firstVisibleIndex } from "@/lib/chart/viewport";
import { DEFAULTS } from "@/config/defaults";
import { FibPrimitive } from "@/lib/fib/fib-primitive";
import { phaseText } from "@/lib/fib/impulse-pullback";
import { PullbackFeed } from "@/lib/fib/pullback-feed";
import { PullbackPrimitive } from "@/lib/fib/pullback-primitive";
import { buildFibGrid, roundToTick } from "@/lib/fib/levels";
import { buildVwapModel, hasMinuteGap, sessionVwap, type SessionVwap, type VwapAnchorState } from "@/lib/chart/vwap-model";
import { VwapOverlay } from "@/lib/chart/vwap-overlay";
import { BookClient } from "@/lib/book/book-client";
import { BookStripPrimitive } from "@/lib/book/book-primitive";
import { HeatmapPrimitive } from "@/lib/book/heatmap-primitive";
import { formatUsdt, type BookScale } from "@/lib/book/bins";
import { setImbalance } from "@/lib/book/imbalance-store";
import type { BookFrame } from "@/lib/book/order-book";
import { StripHoverStore, useStripHover } from "@/lib/book/hover-store";
import { formatAbsorb, hourTurnoverPerMin, pullsText, wallMarketContext } from "@/lib/book/walls";
import { TapeBubblesPrimitive } from "@/lib/tape/bubbles-primitive";
import type { TapeStore } from "@/lib/tape/tape-store";
import { LiquidationFeed } from "@/lib/liquidations/feed";
import { candleLiquidations, liquidationMarkers } from "@/lib/liquidations/markers";
import { serverStream } from "@/lib/stream/server-stream";
import { HtfCache, HtfLevelsFeed, type HtfLevelsModel } from "@/lib/levels/htf-levels-feed";
import { HtfLevelsPrimitive } from "@/lib/levels/htf-levels-primitive";
import { slopingLabel, type SlopingLine } from "@/lib/levels/sloping";
import { SlopingFeed } from "@/lib/levels/sloping-feed";
import { SlopingPrimitive } from "@/lib/levels/sloping-primitive";
import { contextText, type StructureModel } from "@/lib/levels/structure";
import { StructureFeed } from "@/lib/levels/structure-feed";
import { StructurePrimitive } from "@/lib/levels/structure-primitive";
import { HintMarkerTooltip } from "@/components/hints/hint-marker-tooltip";
import type { BookStatus } from "@/lib/book/book-engine";
import type { ChartReader } from "@/lib/hints/chart-reading";
import { HintHoverStore, HoverStore } from "@/lib/hints/marker-hover";
import { momentMarker, type ChartMoment } from "@/lib/chart/moment";
import { hintMarkers, hintMarks, type HintMark } from "@/lib/hints/markers";
import { useAlertLines } from "@/components/chart/use-alert-lines";
import { usePlanLines, type ChartReversal } from "@/components/chart/use-plan-lines";
import { useCalculatorClicks, type ChartCalculator } from "@/components/chart/use-calculator-clicks";
import { PlanPrimitive } from "@/lib/reversal/plan-primitive";
import { LineTooltip, type LineHover } from "@/components/chart/line-tooltip";
import { useLevelAlert } from "@/components/chart/use-level-alert";
import { AlertButton } from "@/components/alerts/alert-button";
import { wallAlertAt } from "@/lib/alerts/levels";
import { AlertLinesPrimitive } from "@/lib/alerts/lines-primitive";
import type { UseAlerts } from "@/lib/alerts/use-alerts";
import { OiLegend, VolumeLegend } from "@/components/chart/pane-legends";
import { browserWsManager } from "@/lib/ws/browser-manager";
import type { BookSource, Candle, Hint, HtfTF, Settings, Side, TF } from "@/lib/types";

const COUNTDOWN_TICK_MS = 250;

// End of the Walls' «last minute» of fills (PRD §8): the exchange clock live; a replayed recording's trades are days
// old, so there the minute ends at the newest trade. The offset is small next to a minute: our clock is enough
const fillNow = () => (process.env.NEXT_PUBLIC_FIXTURES === "1" ? -Infinity : Date.now());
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
  /** The Fib grid settings (PRD §7); no grid when absent. */
  fib?: FibSettings;
  /** Session and anchored VWAP (PRD §5); no lines when absent. */
  vwap?: VwapSettings;
  /** The order book strip (PRD §6, key `B`); no strip when absent. */
  book?: BookSettings;
  /** The order book heatmap under the candles (PRD §6, key `T`), from the same Book Source as the strip. */
  heatmap?: boolean;
  /** The heatmap is on for some timeframe: the books stay open and the worker keeps recording, drawn or not. */
  heatmapRecord?: boolean;
  /** Higher-timeframe period levels (PRD §5, switch «Уровни», key `L`); none when "off" or absent. */
  htfLevels?: "off" | HtfTF;
  /** The 4h Sloping Lines (switch «Наклонные»). */
  slopingLines?: boolean;
  /** Equal highs and lows, BOS, Order Blocks and the side of 1d / 4h (switch «Структура»). */
  structureLayer?: boolean;
  /** The kind of Impulse whose pullback levels are shown («Откат импульса»); null or absent: none. */
  pullback?: Settings["impulseMode"] | null;
  /**
   * Big-trade tape of the shown symbol (PRD §8): the chart gives it the hour's 1m turnover for its threshold, draws
   * its largest prints as circles and labels each Wall with what was filled at it over the last minute.
   */
  tape?: TapeStore;
  /** Hints of the session, newest first (PRD §11.1): the symbol's own are markers on their candles. */
  hints?: readonly Hint[];
  /** Price Alerts of the symbol (PRD §13.4, key `A`); no lines when absent. */
  alerts?: UseAlerts;
  /** The Reversal Setup of the symbol and its Trade Plan (PRD §10.7, key `X`); nothing is drawn when absent. */
  reversal?: ChartReversal;
  /** The manual position calculator (PRD §10.7, `Shift+click`); the clicks do nothing when absent. */
  calculator?: ChartCalculator;
  /** Scroll the chart to the candle of this moment (ms) of this symbol; a new object scrolls again. */
  scrollTo?: { symbol: string; t: number } | null;
  /** The Signal of a backtest's trade the chart was opened at (PRD §12.5): marked on its candle. */
  moment?: ChartMoment | null;
  /** Status of the shown order book, by symbol and source; a null key while the strip is hidden. */
  onBookStatus?: (key: string | null, status: BookStatus) => void;
  /** Every frame of the shown order book, for the book Hints; null when the strip shows none. */
  onBookFrame?: (frame: BookFrame | null) => void;
  /** Gets a reader of the shown candles and lines, for the chart Hints; null when the chart is gone. */
  onChartReader?: (read: ChartReader | null) => void;
  /** The tickSize of the symbol is loaded. */
  onTickSize?: (symbol: string, tickSize: string) => void;
}

const NO_HINTS: readonly Hint[] = [];

// A scroll to an old candle whose history could not be loaded is tried again for 30 s
const SCROLL_RETRY_MS = 1000;
const SCROLL_RETRIES = 30;

export interface BookSettings {
  show: boolean;
  scale: BookScale;
  /** Book Source chosen in the strip header (setting `bookSource`). */
  source: BookSource;
  /** «Показывать RPI»: the Binance RPI layer. */
  rpi: boolean;
  onSourceChange?: (source: BookSource) => void;
}

export interface VwapSettings {
  /** Both lines shown («VWAP» in the header, key `V`). */
  show: boolean;
  /** The ±1σ / ±2σ / ±2.5σ bands of the session VWAP. */
  bands: boolean;
  /** The anchor of this symbol chosen with `Alt+Shift+click` (open time of a bar), or null for point A of the Swing Leg. */
  manualT: number | null;
  /** `Alt+Shift+click` on a candle (its open time) or on empty space (null). */
  onAnchor: (t: number | null) => void;
}

interface VwapReadout {
  key: string;
  session: number | null;
  anchored: number | null;
  anchor: VwapAnchorState;
  /** tickSize the values are shown with. */
  tick: string;
}

export interface FibSettings {
  show: boolean;
  orientation: Settings["fibOrientation"];
  /** «Свеча» or «Колено» (Swing Leg), key `Z`. */
  anchor: Settings["fibAnchor"];
  forming: boolean;
  levels: number[];
}

// Until the symbol's tickSize is known the levels are rounded to this (finer than any Binance tick)
const FALLBACK_TICK = "0.00000001";

export function CandleChart({
  symbol, tf, ticker, clockOffsetMs = 0, onStatus, onLastCandle, onData, levelLine = null, cvdAnchor = "firstVisible", fib, vwap, book, heatmap = false, heatmapRecord = false, htfLevels = "off", slopingLines = false, structureLayer = false, pullback = null, tape, alerts, reversal, calculator,
  hints = NO_HINTS, scrollTo = null, moment = null, onBookStatus, onBookFrame, onChartReader, onTickSize,
}: CandleChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const priceLineRef = useRef<IPriceLine | null>(null);
  // The forming candle of the shown series; drives the price line colour and countdown
  const formingRef = useRef<Candle | null>(null);
  const panesRef = useRef<ChartPanes | null>(null);
  const fibRef = useRef<FibPrimitive | null>(null);
  const bookRef = useRef<BookStripPrimitive | null>(null);
  const heatmapRef = useRef<HeatmapPrimitive | null>(null);
  const htfRef = useRef<HtfLevelsPrimitive | null>(null);
  const slopingRef = useRef<SlopingPrimitive | null>(null);
  const slopingLinesRef = useRef<{ symbol: string; lines: readonly SlopingLine[] } | null>(null);
  const pullbackRef = useRef<PullbackPrimitive | null>(null);
  const structureRef = useRef<StructurePrimitive | null>(null);
  const structureModelRef = useRef<{ symbol: string; model: StructureModel } | null>(null);
  const [structureText] = useState(() => new HoverStore<string>());
  // over a Sloping Line, a level of the pullback or of the structure
  const [lineHover] = useState(() => new HoverStore<LineHover>());
  const bubblesRef = useRef<TapeBubblesPrimitive | null>(null);
  const alertLinesRef = useRef<AlertLinesPrimitive | null>(null);
  const planRef = useRef<PlanPrimitive | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const liqFeedRef = useRef<LiquidationFeed | null>(null);
  const drawMarkersRef = useRef<() => void>(() => {});
  const hintsRef = useRef<readonly Hint[]>(hints);
  const hintMarksRef = useRef<HintMark[]>([]);
  const momentRef = useRef<ChartMoment | null>(moment);
  const [hintHover] = useState(() => new HintHoverStore());
  // A scroll asked for and not done yet: the candles of its symbol may still be loading
  const scrollRef = useRef<{ symbol: string; t: number } | null>(null);
  const applyScrollRef = useRef<() => void>(() => {});
  // That scroll waits for older candles, or gave up on them: until then the chart shows another time than was asked for
  const [jump, setJump] = useState<{ target: { symbol: string; t: number }; failed: boolean } | null>(null);
  const loadOlderRef = useRef<(until?: number) => Promise<boolean>>(async () => false);
  // the tape of the shown symbol, read by the book frame handler for the Walls' fills
  const tapeRef = useRef<TapeStore | undefined>(tape);
  // the Fib 1.414–1.618 zone while the grid is shown: a confluence for the HTF Zone Strength (PRD §5 Layer 2)
  const fibZoneRef = useRef<readonly [number, number] | null>(null);
  // The higher-timeframe levels and the session VWAP as they are drawn, for the chart Hints
  const htfModelRef = useRef<HtfLevelsModel | null>(null);
  const sessionVwapRef = useRef<SessionVwap | null>(null);
  // The candle feed is live: not loading, and not repairing what a lost connection left out
  const feedLiveRef = useRef(false);
  // Higher-timeframe candles and POCs seen so far: switching the levels back draws them at once (PRD §5)
  const [htfCache] = useState(() => new HtfCache());
  // Room the default zoom keeps free right of the last candle for the book strip, while it is shown (PRD §6)
  const reserveRef = useRef<() => { reservePx: number; paneWidthPx: number } | undefined>(() => undefined);
  // tickSize of the shown symbol (decimal string), null until it is loaded
  const tickSizeRef = useRef<{ symbol: string; tickSize: string } | null>(null);
  const tickSizeOf = useCallback(
    (of: string) => (tickSizeRef.current?.symbol === of ? tickSizeRef.current.tickSize : FALLBACK_TICK), [],
  );
  const takenRef = useRef(alerts?.taken);
  const wallAlertOffer = useCallback((frame: BookFrame, price: number) => {
    const alert = takenRef.current ? wallAlertAt(frame, price, tickSizeOf(frame.symbol)) : null;
    return alert && !takenRef.current?.has(alert.price) ? alert : null;
  }, [tickSizeOf]);
  const rebuildFibRef = useRef<() => void>(() => {});
  const vwapRef = useRef<VwapOverlay | null>(null);
  // 1m candles the VWAP sums run over (PRD §5), whatever the chart timeframe; null while VWAP is off
  const oneMinuteRef = useRef<{ symbol: string; candles: Candle[]; fromListing: boolean } | null>(null);
  const rebuildVwapRef = useRef<() => void>(() => {});
  const onVwapAnchorRef = useRef<(t: number | null) => void>(() => {});
  const [vwapReadout, setVwapReadout] = useState<VwapReadout | null>(null);
  // Anchor candle picked by `Alt+click` (PRD §7), tagged with the symbol and timeframe it was picked on
  const [manualAnchor, setManualAnchor] = useState<{ key: string; t: number } | null>(null);
  // the tag hides an anchor of the previous symbol at once; the effect below then forgets it, so A → B → A starts on auto
  const manualT = manualAnchor?.key === `${symbol}|${tf}` ? manualAnchor.t : null;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on a symbol or timeframe switch
    setManualAnchor((prev) => (prev && prev.key !== `${symbol}|${tf}` ? null : prev));
  }, [symbol, tf]);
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
  const tfRef = useRef(tf);
  // the last book frame, for the hover tooltip of the strip
  const bookFrameRef = useRef<BookFrame | null>(null);
  const [stripHover] = useState(() => new StripHoverStore());
  const refreshPriceLineRef = useRef<() => void>(() => {});
  const callbacks = useRef({ onStatus, onLastCandle, onData, onBookStatus, onBookFrame, onChartReader, onTickSize });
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
    callbacks.current = { onStatus, onLastCandle, onData, onBookStatus, onBookFrame, onChartReader, onTickSize };
    tapeRef.current = tape;
    takenRef.current = alerts?.taken;
    clockOffsetRef.current = clockOffsetMs;
    tfRef.current = tf;
    // the anchor is not touched while the lines are hidden: the click would change nothing visible
    onVwapAnchorRef.current = vwap?.show ? vwap.onAnchor : () => {};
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
    // added after the candles, so the lines are drawn over them
    vwapRef.current = new VwapOverlay(chart);
    // the heatmap goes under everything of the main pane (PRD §6 «Отрисовка»: `zOrder: 'bottom'`)
    const heatmapPrimitive = new HeatmapPrimitive(chart, seriesRef.current);
    chart.panes()[0].attachPrimitive(heatmapPrimitive);
    heatmapRef.current = heatmapPrimitive;
    // the period levels go under the Fib grid: its zone is the one the trader acts on
    const htfPrimitive = new HtfLevelsPrimitive();
    seriesRef.current.attachPrimitive(htfPrimitive);
    htfRef.current = htfPrimitive;
    const newestCandle = () => {
      const last = shownRef.current.at(-1);
      return last ? { t: last.t, tfMs: tfMs(tfRef.current) } : null;
    };
    const pullbackPrimitive = new PullbackPrimitive(newestCandle);
    seriesRef.current.attachPrimitive(pullbackPrimitive);
    pullbackRef.current = pullbackPrimitive;
    const slopingPrimitive = new SlopingPrimitive(newestCandle);
    seriesRef.current.attachPrimitive(slopingPrimitive);
    slopingRef.current = slopingPrimitive;
    const structurePrimitive = new StructurePrimitive(newestCandle);
    seriesRef.current.attachPrimitive(structurePrimitive);
    structureRef.current = structurePrimitive;
    const fibPrimitive = new FibPrimitive();
    seriesRef.current.attachPrimitive(fibPrimitive);
    fibRef.current = fibPrimitive;
    const bookPrimitive = new BookStripPrimitive();
    seriesRef.current.attachPrimitive(bookPrimitive);
    bookRef.current = bookPrimitive;
    // the big prints over the candles and the levels, under nothing that the trader reads off the strip
    const bubblesPrimitive = new TapeBubblesPrimitive();
    seriesRef.current.attachPrimitive(bubblesPrimitive);
    bubblesRef.current = bubblesPrimitive;
    // the Trade Plan: its bands under the candles, its lines over the levels it was made from
    const planPrimitive = new PlanPrimitive();
    seriesRef.current.attachPrimitive(planPrimitive);
    planRef.current = planPrimitive;
    // the trader's own lines over everything
    const alertLines = new AlertLinesPrimitive();
    seriesRef.current.attachPrimitive(alertLines);
    alertLinesRef.current = alertLines;
    markersRef.current = createSeriesMarkers<Time>(seriesRef.current, []);
    return () => {
      chart.remove();
      markersRef.current = null;
      bubblesRef.current = null;
      alertLinesRef.current = null;
      planRef.current = null;
      fibRef.current = null;
      htfRef.current = null;
      slopingRef.current = null;
      structureRef.current = null;
      pullbackRef.current = null;
      bookRef.current = null;
      heatmapRef.current = null;
      vwapRef.current = null;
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

  // Big-trade tape (PRD §8): once a second the tape gets the hour's 1m turnover of the shown candles for its threshold
  // (only candles of this symbol: right after a switch the old symbol's are still shown); its prints of 5 thresholds
  // and more are circles on the candles; each Wall label carries what was filled at it over the last minute
  useEffect(() => {
    const bubbles = bubblesRef.current;
    const container = containerRef.current;
    if (!bubbles || !container) return;
    const candleMs = tfMs(tf);
    if (!tape) {
      bubbles.setPrints([], 0, candleMs);
      bookRef.current?.setFilled(null);
      return;
    }
    const filled = (side: "bid" | "ask", from: number, to: number) => tape.tape.filled(side, from, to, fillNow());
    bookRef.current?.setFilled(filled);
    const draw = () => {
      const { bubbles: prints } = tape.snapshot();
      bubbles.setPrints(prints, tape.tape.chartThreshold(), candleMs);
      // Read by the e2e tests: the circles themselves are drawn on the canvas
      container.dataset.tapeBubbles = prints.map((p) => `${p.side}:${p.price}:${Math.round(p.usdt)}`).join(" ");
      container.dataset.tapeChartThreshold = String(Math.round(tape.tape.chartThreshold()));
    };
    const turnover = () => {
      // fresh candles of this symbol only: a cached series may be hours old, the previous symbol's is another market
      if (container.dataset.key !== `${symbol}|${tf}` || container.dataset.source !== "network") return;
      tape.setTurnover(hourTurnoverPerMin(shownRef.current, candleMs));
    };
    turnover();
    draw();
    const off = tape.subscribe(draw);
    const timer = setInterval(turnover, 1000);
    return () => {
      off();
      clearInterval(timer);
      bubbles.setPrints([], 0, candleMs);
      bookRef.current?.setFilled(null);
      container.dataset.tapeBubbles = "";
    };
  }, [tape, symbol, tf]);

  // Liquidations of the symbol (PRD §8): the stored minutes and the live ones from `/api/stream`, whatever the timeframe
  useEffect(() => {
    const stream = serverStream();
    const feed = new LiquidationFeed({ symbol, hub: stream.liquidations, onChange: () => drawMarkersRef.current() });
    liqFeedRef.current = feed;
    feed.start();
    const release = stream.retain();
    return () => {
      feed.stop();
      release();
      liqFeedRef.current = null;
    };
  }, [symbol]);

  // Markers of the candles, one set so that those of one candle stack: liquidations summed per candle, then the hints
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const candleMs = tfMs(tf);
    let drawn = "";
    const draw = () => {
      const feed = liqFeedRef.current;
      if (!feed) return;
      // after a switch the shown candles are the previous symbol's until the new ones arrive
      const candles = container.dataset.key === `${symbol}|${tf}` ? shownRef.current : [];
      // called on every kline event: nothing to do unless a candle, a liquidation or a hint was added
      const state = `${feed.version()}:${inputId(hintsRef.current)}:${momentRef.current?.t}:${candles.length}:${candles[0]?.t}:${candles.at(-1)?.t}`;
      if (state === drawn) return;
      drawn = state;
      const sums = candleLiquidations(feed.minutes(), candles, candleMs);
      const marks = hintMarks(hintsRef.current, symbol, candles, candleMs);
      hintMarksRef.current = marks;
      const signalMarker = momentMarker(momentRef.current, symbol, candles, candleMs);
      // the library wants them in time order; the sort is stable, so a candle's liquidations stay next to it
      markersRef.current?.setMarkers(
        [...liquidationMarkers(sums), ...hintMarkers(marks), ...signalMarker].sort((a, b) => (a.time as number) - (b.time as number)),
      );
      // Read by the e2e tests: the markers themselves are drawn on the canvas
      container.dataset.liquidations = sums.map((s) => `${s.t}:${s.side}:${Math.round(s.usdt)}:${s.tier}`).join(" ");
      container.dataset.moment = signalMarker.length > 0 ? String((signalMarker[0].time as number) * 1000) : "";
      container.dataset.hints = marks.map((m) => `${m.t}:${m.ruleId}`).join(" ");
    };
    drawMarkersRef.current = draw;
    draw();
    return () => {
      drawMarkersRef.current = () => {};
    };
  }, [symbol, tf]);

  useEffect(() => {
    hintsRef.current = hints;
    momentRef.current = moment;
    drawMarkersRef.current();
  }, [hints, moment]);

  // Hover over a hint marker shows its text (PRD §11.1)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const onMove = ({ point, hoveredInfo }: MouseEventParams<Time>) => {
      const mark = point && hintMarksRef.current.find((m) => m.id === hoveredInfo?.objectId);
      hintHover.set(mark ? { x: point.x, y: point.y, hints: mark.hints } : null);
      const line = point && slopingLinesRef.current?.lines.find((l) => `sloping|${l.key}` === hoveredInfo?.objectId);
      const label = line ? slopingLabel(line)
        : point ? pullbackRef.current?.labelOf(hoveredInfo?.objectId) ?? structureRef.current?.labelOf(hoveredInfo?.objectId) : undefined;
      lineHover.set(point && label ? { x: point.x, y: point.y, label } : null);
    };
    chart.subscribeCrosshairMove(onMove);
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      hintHover.set(null);
      lineHover.set(null);
    };
  }, [hintHover, lineHover]);

  // The chart Hints (PRD §11) read what is on the screen once a second
  useEffect(() => {
    callbacks.current.onChartReader?.(() => {
      const container = containerRef.current;
      const candles = shownRef.current;
      if (!feedLiveRef.current || container?.dataset.key !== `${symbol}|${tf}` || container.dataset.source !== "network" || candles.length === 0) return null;
      // without the tickSize the zones are not rounded yet
      const model = tickSizeRef.current?.symbol === symbol && htfModelRef.current?.symbol === symbol ? htfModelRef.current : null;
      return {
        symbol, tf, candles, fibZone: fibZoneRef.current, vwap: sessionVwapRef.current,
        levels: model && { htf: model.htf, ph: model.levels.ph, pl: model.levels.pl, zones: model.zones },
        sloping: slopingLinesRef.current?.symbol === symbol ? slopingLinesRef.current.lines : [],
        structure: structureModelRef.current?.symbol === symbol ? structureModelRef.current.model : null,
      };
    });
    return () => callbacks.current.onChartReader?.(null);
  }, [symbol, tf]);

  // Scroll to the candle of a hint picked in the history (PRD §11.1) or of a backtest's trade (§12.5): at once, or when the
  // symbol's candles arrive
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    let tried: typeof scrollRef.current = null;
    const apply = (nothingOlder = false) => {
      const target = scrollRef.current;
      const container = containerRef.current;
      const timeScale = chartRef.current?.timeScale();
      const range = timeScale?.getVisibleLogicalRange();
      if (!target || !container || !timeScale || !range) return;
      if (container.dataset.key !== `${symbol}|${tf}` || container.dataset.source !== "network" || target.symbol !== symbol) return;
      const oldest = shownRef.current[0];
      if (oldest && oldest.t > target.t && !nothingOlder) {
        if (tried !== target) {
          tried = target;
          retries = 0;
          setJump({ target, failed: false });
        }
        // older than what is loaded: everything up to a screen before it, or no more comes
        void loadOlderRef.current(target.t - DEFAULTS.chart.visibleBars * tfMs(tf)).then((exhausted) => {
          if (scrollRef.current !== target || applyScrollRef.current !== apply) return;
          if (exhausted || (shownRef.current[0]?.t ?? Infinity) <= target.t) return apply(true);
          // the request failed, or another page is on its way: again soon, but the view must not jump long after the click
          clearTimeout(retry);
          if (++retries <= SCROLL_RETRIES) retry = setTimeout(apply, SCROLL_RETRY_MS);
          else {
            scrollRef.current = null;
            tried = null;
            setJump({ target, failed: true });
          }
        });
        return;
      }
      scrollRef.current = null;
      tried = null;
      setJump(null);
      const index = Math.max(0, shownRef.current.findLastIndex((c) => c.t <= target.t));
      const half = (range.to - range.from) / 2;
      timeScale.setVisibleLogicalRange({ from: index - half, to: index + half });
      container.dataset.scrolledTo = String(shownRef.current[index]?.t ?? "");
    };
    applyScrollRef.current = apply;
    return () => {
      clearTimeout(retry);
      applyScrollRef.current = () => {};
      // the trader went on to another chart; a target of the symbol that comes now stays
      if (scrollRef.current?.symbol === symbol) scrollRef.current = null;
      setJump(null);
    };
  }, [symbol, tf]);
  useEffect(() => {
    scrollRef.current = scrollTo;
    applyScrollRef.current();
  }, [scrollTo]);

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

  // Fib grid (PRD §7): rebuilt on every candle event, so a close moves it at once; the timer also catches a close
  // the exchange has not reported yet (the candle's time is over)
  const fibShow = fib?.show ?? false;
  const fibOrientation = fib?.orientation ?? "extension";
  const fibAnchorMode = fib?.anchor ?? "candle";
  const fibForming = fib?.forming ?? false;
  const fibLevelsKey = (fib?.levels ?? []).join(",");
  useEffect(() => {
    const primitive = fibRef.current;
    const container = containerRef.current;
    if (!primitive || !container) return;
    const visible = fibLevelsKey === "" ? [] : fibLevelsKey.split(",").map(Number);
    primitive.setVisibleLevels(visible);
    primitive.setShown(fibShow);
    container.dataset.fib = fibShow ? "on" : "off";
    const rebuild = () => {
      const tick = tickSizeRef.current?.symbol === symbol ? tickSizeRef.current.tickSize : FALLBACK_TICK;
      // after a switch the shown candles are the previous symbol's until the new ones arrive
      const candles = container.dataset.key === `${symbol}|${tf}` ? shownRef.current : [];
      const grid = buildFibGrid(candles, {
        orientation: fibOrientation, anchorMode: fibAnchorMode, forming: fibForming, manualT, tickSize: tick, tfMs: tfMs(tf),
        nowMs: Date.now() + clockOffsetRef.current, ks: DEFAULTS.fib.levels, doji: DEFAULTS.fib.doji, zigzag: DEFAULTS.fib.zigzag,
      });
      // point B is the anchor candle itself
      const leg = grid?.leg ? {
        aTime: candles[grid.leg.a.index].t / 1000, aPrice: grid.leg.a.price, bTime: grid.candle.t / 1000, bPrice: grid.leg.b.price,
      } : null;
      const z1 = grid?.levels.find((l) => l.k === DEFAULTS.fib.zones.highlight[0]);
      const z2 = grid?.levels.find((l) => l.k === DEFAULTS.fib.zones.highlight[1]);
      fibZoneRef.current = fibShow && z1 && z2 ? [z1.price, z2.price] : null;
      primitive.setGrid(grid && {
        time: grid.candle.t / 1000, index: grid.index, high: grid.candle.h, anchor: grid.anchor, levels: grid.levels, leg,
      });
      // Read by the e2e tests: the grid itself is drawn on the canvas
      container.dataset.fibAnchorT = grid ? String(grid.candle.t) : "";
      container.dataset.fibAnchor = grid?.anchor ?? "";
      container.dataset.fibLevels = grid ? grid.levels.map((l) => `${l.k}:${l.price}`).join(" ") : "";
      // «A-time:A-price B-time:B-price» (ms) of the Swing Leg, empty for a candle anchor
      container.dataset.fibLeg = leg ? `${leg.aTime * 1000}:${leg.aPrice} ${leg.bTime * 1000}:${leg.bPrice}` : "";
      // where the anchor candle's middle is on screen, so a test can `Alt+click` it
      const x = grid ? chartRef.current?.timeScale().timeToCoordinate((grid.candle.t / 1000) as Time) : null;
      const y = grid ? seriesRef.current?.priceToCoordinate((grid.candle.h + grid.candle.l) / 2) : null;
      container.dataset.fibAnchorXy = x != null && y != null ? `${Math.round(x)},${Math.round(y)}` : "";
      container.dataset.barSpacing = String(chartRef.current?.timeScale().options().barSpacing ?? "");
    };
    rebuildFibRef.current = rebuild;
    rebuild();
    const timer = setInterval(rebuild, PANES_TICK_MS);
    return () => {
      clearInterval(timer);
      rebuildFibRef.current = () => {};
    };
  }, [symbol, tf, fibShow, fibOrientation, fibAnchorMode, fibForming, fibLevelsKey, manualT]);

  // The zone blinks when the price enters it (PRD §7)
  useEffect(() => {
    const primitive = fibRef.current;
    const container = containerRef.current;
    if (!primitive || !container) return;
    return ticker.subscribe(() => {
      primitive.setPrice(ticker.snapshot().lastPrice);
      if (primitive.flashing()) container.dataset.fibFlashAt = String(Date.now());
    });
  }, [ticker]);

  // `Alt+click` on a candle makes it the anchor, on empty space returns to the auto anchor (PRD §7)
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return;
    const key = `${symbol}|${tf}`;
    const onClick = (param: MouseEventParams<Time>) => {
      if (!param.sourceEvent?.altKey || param.sourceEvent.shiftKey || param.paneIndex !== 0 || !param.point) return;
      const index = param.logical === undefined ? -1 : Math.round(param.logical);
      const candle = shownRef.current[index];
      const yHigh = candle ? series.priceToCoordinate(candle.h) : null;
      const yLow = candle ? series.priceToCoordinate(candle.l) : null;
      const onCandle = yHigh !== null && yLow !== null
        && param.point.y >= yHigh - DEFAULTS.fib.clickSlackPx && param.point.y <= yLow + DEFAULTS.fib.clickSlackPx;
      setManualAnchor(onCandle && candle ? { key, t: candle.t } : null);
    };
    chart.subscribeClick(onClick);
    return () => chart.unsubscribeClick(onClick);
  }, [symbol, tf]);

  // VWAP 1m candles (PRD §5): their own kline_1m stream on the shared socket and up to 1500 candles of history, loaded
  // only while VWAP is shown; the chart timeframe does not matter
  const vwapShow = vwap?.show ?? false;
  // bumped when a reconnect left a hole in the 1m candles: the VWAP sums need every minute, so the feed starts over
  const [oneMinuteEpoch, setOneMinuteEpoch] = useState(0);
  useEffect(() => {
    if (!vwapShow) {
      oneMinuteRef.current = null;
      rebuildVwapRef.current();
      return;
    }
    const controller = new AbortController();
    const limit = DEFAULTS.vwap.oneMinuteBars;
    let fromListing = false;
    oneMinuteRef.current = { symbol, candles: [], fromListing };
    const store = (candles: Candle[] | null) => {
      if (candles) oneMinuteRef.current = { symbol, candles, fromListing };
    };
    const feed = new CandleFeed({
      symbol, tf: "1m", historyLimit: limit,
      stream: browserWsManager(),
      fetchHistory: (n, endTime) => fetchKlines(symbol, "1m", n, controller.signal, endTime),
      onSnapshot: (candles) => {
        // a short first page is the whole history: the symbol was listed after its first candle
        fromListing = candles.length < limit;
        store(candles);
        rebuildVwapRef.current();
      },
      onRepair: (candles) => {
        // the repair reloads only the last `ws.resyncCandles` minutes; a longer outage leaves a hole a cumulative sum
        // would carry silently for the rest of the day
        if (hasMinuteGap(candles)) setOneMinuteEpoch((n) => n + 1);
        store(candles);
        rebuildVwapRef.current();
      },
      onOlder: () => {},
      onUpdate: () => store(feed.candles()),
      onStatus: () => {},
    });
    feed.start();
    return () => {
      controller.abort();
      feed.stop();
      oneMinuteRef.current = null;
    };
  }, [symbol, vwapShow, oneMinuteEpoch]);

  // VWAP lines (PRD §5): rebuilt when either series changes and every 500 ms, which also catches the live 1m candle
  const vwapBands = vwap?.bands ?? false;
  const vwapManualT = vwap?.manualT ?? null;
  useEffect(() => {
    const overlay = vwapRef.current;
    const container = containerRef.current;
    if (!overlay || !container) return;
    const key = `${symbol}|${tf}`;
    container.dataset.vwap = vwapShow ? "on" : "off";
    // what the last build was made from: nothing new (same arrays, same minute and tick) means nothing to redo
    let built = "";
    const rebuild = () => {
      const oneMinute = oneMinuteRef.current?.symbol === symbol ? oneMinuteRef.current : null;
      if (!vwapShow || !oneMinute) {
        built = "";
        overlay.clear();
        sessionVwapRef.current = null;
        container.dataset.vwapSession = "";
        container.dataset.vwapSessionT = "";
        container.dataset.vwapAnchored = "";
        container.dataset.vwapAnchorT = "";
        container.dataset.vwapAnchor = "";
        container.dataset.vwapBands = "";
        setVwapReadout(null);
        return;
      }
      const bars = container.dataset.key === key ? shownRef.current : [];
      const nowMs = Date.now() + clockOffsetRef.current;
      const tick = tickSizeRef.current?.symbol === symbol ? tickSizeRef.current.tickSize : FALLBACK_TICK;
      const inputs = [inputId(oneMinute.candles), inputId(bars), Math.floor(nowMs / 60_000), tick].join("|");
      if (inputs === built) return;
      built = inputs;
      const model = buildVwapModel({
        oneMinute: oneMinute.candles, oneMinuteFromListing: oneMinute.fromListing, bars, tfMs: tfMs(tf), nowMs, manualT: vwapManualT, zigzag: DEFAULTS.fib.zigzag, bands: DEFAULTS.vwap.bands,
      });
      overlay.set(model.session, model.anchored, vwapBands);
      sessionVwapRef.current = sessionVwap(model, oneMinute.candles, DEFAULTS.vwap.bands);
      const session = model.session.at(-1)?.point ?? null;
      const anchored = model.anchored.at(-1)?.point.vwap ?? null;
      // Read by the e2e tests: the lines themselves are drawn on the canvas
      container.dataset.vwapSession = session ? String(session.vwap) : "";
      container.dataset.vwapSessionT = session ? String(session.t) : "";
      container.dataset.vwapBands = vwapBands && session
        ? [session.lower25, session.lower2, session.lower1, session.upper1, session.upper2, session.upper25].join(" ") : "";
      container.dataset.vwapAnchored = anchored === null ? "" : String(anchored);
      container.dataset.vwapAnchorT = model.anchorT === null ? "" : String(model.anchorT);
      container.dataset.vwapAnchor = model.anchor;
      const next: VwapReadout = { key, session: session?.vwap ?? null, anchored, anchor: model.anchor, tick };
      setVwapReadout((prev) => (prev && prev.key === next.key && prev.session === next.session && prev.anchored === next.anchored
        && prev.anchor === next.anchor && prev.tick === next.tick ? prev : next));
    };
    rebuildVwapRef.current = rebuild;
    rebuild();
    const timer = vwapShow ? setInterval(rebuild, PANES_TICK_MS) : null;
    return () => {
      if (timer) clearInterval(timer);
      rebuildVwapRef.current = () => {};
    };
  }, [symbol, tf, vwapShow, vwapBands, vwapManualT]);

  // `Alt+Shift+click` on a candle anchors the VWAP there, on empty space returns it to point A of the Swing Leg (PRD §4)
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return;
    const onClick = (param: MouseEventParams<Time>) => {
      if (!param.sourceEvent?.altKey || !param.sourceEvent.shiftKey || param.paneIndex !== 0 || !param.point) return;
      const index = param.logical === undefined ? -1 : Math.round(param.logical);
      const candle = shownRef.current[index];
      const yHigh = candle ? series.priceToCoordinate(candle.h) : null;
      const yLow = candle ? series.priceToCoordinate(candle.l) : null;
      const onCandle = yHigh !== null && yLow !== null
        && param.point.y >= yHigh - DEFAULTS.fib.clickSlackPx && param.point.y <= yLow + DEFAULTS.fib.clickSlackPx;
      onVwapAnchorRef.current(onCandle && candle ? candle.t : null);
    };
    chart.subscribeClick(onClick);
    return () => chart.unsubscribeClick(onClick);
  }, []);

  // Order book strip (PRD §6): the Bybit and Binance books live in a Web Worker, which is asked for the bins of the
  // visible price range at most every `book.strip.redrawMs`; the sockets are closed while the strip is hidden
  const bookShow = book?.show ?? false;
  // the books are open while the strip or the heatmap needs them
  // (the heatmap records while it is on for any timeframe: a glance at another one must not drop its history)
  const bookActive = bookShow || heatmap || heatmapRecord;
  const bookScale = book?.scale ?? DEFAULTS.book.strip.scale;
  const bookSource = book?.source ?? DEFAULTS.book.source;
  const bookRpi = book?.rpi ?? false;
  const bookOptionsRef = useRef({ source: bookSource, rpi: bookRpi });
  const [bookClient, setBookClient] = useState<BookClient | null>(null);
  const bookClientRef = useRef<BookClient | null>(null);
  // what the strip shows now (`sum` falls back to Binance off Bybit) and the price scale's width, for the header
  const [shownSource, setShownSource] = useState<{ symbol: string; source: BookSource } | null>(null);
  const [scaleWidth, setScaleWidth] = useState(0);
  useEffect(() => {
    const client = new BookClient();
    bookClientRef.current = client;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the worker exists only in the browser, after mount
    setBookClient(client);
    return () => client.dispose();
  }, []);
  useEffect(() => {
    bookRef.current?.setScale(bookScale);
  }, [bookScale]);
  useEffect(() => {
    const options = { source: bookSource, rpi: bookRpi };
    const changed = options.source !== bookOptionsRef.current.source || options.rpi !== bookOptionsRef.current.rpi;
    bookOptionsRef.current = options;
    if (changed && bookActive) bookClient?.configure(options);
  }, [bookSource, bookRpi, bookActive, bookClient]);
  useEffect(() => {
    reserveRef.current = () => {
      const chart = chartRef.current;
      if (!bookShow || !chart) return undefined;
      const paneWidthPx = chart.timeScale().width();
      return { reservePx: DEFAULTS.book.strip.widthPx + DEFAULTS.book.strip.gapPx, paneWidthPx };
    };
  }, [bookShow]);
  useEffect(() => {
    const primitive = bookRef.current;
    const chart = chartRef.current;
    const series = seriesRef.current;
    const container = containerRef.current;
    if (!primitive || !chart || !series || !container || !bookClient) return;
    primitive.setShown(bookShow);
    container.dataset.book = bookShow ? "on" : "off";
    primitive.setFrame(null);
    primitive.setStatus("loading");
    // the previous symbol's frame must not be read as this one's
    for (const key of [
      "bookStatus", "bookBins", "bookStep", "bookCoverage", "bookTs", "bookSource", "bookExchanges", "bookRpi", "bookWalls",
      "bookPulled", "bookImbalance", "bookWallFills", "bookWallPulls",
    ] as const) {
      container.dataset[key] = "";
    }
    bookFrameRef.current = null;
    setImbalance(null);
    callbacks.current.onBookStatus?.(null, "idle");
    callbacks.current.onBookFrame?.(null);
    if (!bookActive) {
      bookClient.close();
      return;
    }
    // back from a hidden tab the browser may have slowed the timers and the sockets: every book starts over from a
    // fresh snapshot rather than trusting what it kept. A glance at another tab (under `rebuildAfterHiddenMs`) is not
    // worth the snapshots' REST weight
    let hiddenAt = document.hidden ? Date.now() : null;
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt ??= Date.now();
        return;
      }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      if (away < DEFAULTS.book.strip.rebuildAfterHiddenMs) return;
      bookClient.rebuild();
      container.dataset.bookRebuiltAt = String(Date.now());
    };
    document.addEventListener("visibilitychange", onVisibility);
    const offVisibility = () => document.removeEventListener("visibilitychange", onVisibility);
    // the heatmap fixes its bin step in ticks of the symbol: the worker gets the tickSize as soon as it is known
    const sendTickSize = () => {
      const known = tickSizeRef.current;
      if (known?.symbol === symbol) bookClient.setTickSize(symbol, known.tickSize);
    };
    if (!bookShow) {
      // the heatmap alone: the books stay open for it, the strip asks for nothing
      bookClient.onStatus(() => {});
      bookClient.onFrame(() => {});
      bookClient.open(symbol, bookOptionsRef.current);
      sendTickSize();
      return offVisibility;
    }
    bookClient.onStatus((s, status, source) => {
      if (s !== symbol) return;
      primitive.setStatus(status);
      container.dataset.bookStatus = status;
      container.dataset.bookSource = source;
      callbacks.current.onBookStatus?.(`${symbol}|${source}`, status);
      setShownSource((prev) => (prev?.symbol === symbol && prev.source === source ? prev : { symbol, source }));
    });
    bookClient.onFrame((frame) => {
      if (frame.symbol !== symbol) return;
      primitive.setFrame(frame);
      bookFrameRef.current = frame;
      stripHover.frame(frame, wallAlertOffer);
      callbacks.current.onBookFrame?.(frame);
      setImbalance({ symbol, bands: frame.imbalance });
      setShownSource((prev) => (prev?.symbol === symbol && prev.source === frame.source ? prev : { symbol, source: frame.source }));
      // Read by the e2e tests: the strip itself is drawn on the canvas
      container.dataset.bookStatus = frame.status;
      container.dataset.bookSource = frame.source;
      container.dataset.bookExchanges = frame.exchanges.map((e) => `${e.exchange}:${e.status}`).join(" ");
      container.dataset.bookRpi = frame.rpi ? "on" : "off";
      container.dataset.bookStep = String(frame.step);
      container.dataset.bookBins = frame.bins
        .map((b) => `${b.from}:${Math.round(b.bidUsdt)}:${Math.round(b.askUsdt)}:${Math.round(b.rpiUsdt ?? 0)}`).join(" ");
      container.dataset.bookCoverage = frame.coverage.map((c) => `${c.exchange}:${c.bid ?? ""}:${c.ask ?? ""}`).join(" ");
      container.dataset.bookTs = String(frame.ts);
      container.dataset.bookWalls = frame.walls
        .map((w) => `${w.side}:${w.from}:${Math.round(w.usdt)}:${w.confirmed ? "on" : "new"}:${Math.round(w.ageSec)}`).join(" ");
      container.dataset.bookWallPulls = frame.walls.filter((w) => w.pulls > 0).map((w) => `${w.side}:${w.from}:${w.pulls}`).join(" ");
      container.dataset.bookWallFills = tapeRef.current
        ? frame.walls.map((w) => `${w.side}:${w.from}:${Math.round(tapeRef.current!.tape.filled(w.side, w.from, w.to, fillNow()))}`).join(" ")
        : "";
      container.dataset.bookPulled = frame.pulled.map((p) => `${p.side}:${p.price}:${Math.round(p.usdt)}`).join(" ");
      container.dataset.bookImbalance = frame.imbalance.map((b) => `${b.pct}:${b.value ?? ""}`).join(" ");
      container.dataset.bookFrameAt = String(Date.now());
    });
    bookClient.open(symbol, bookOptionsRef.current);
    sendTickSize();
    const request = () => {
      // PRD §15 «Видимость вкладки»: nothing is redrawn while the tab is hidden
      if (document.hidden) return;
      const height = chart.panes()[0]?.getHeight() ?? 0;
      const top = series.coordinateToPrice(0);
      const bottom = series.coordinateToPrice(height);
      setScaleWidth(chart.priceScale("right").width());
      if (height <= 0 || top === null || bottom === null) return;
      const tick = tickSizeRef.current?.symbol === symbol ? tickSizeRef.current.tickSize : FALLBACK_TICK;
      // ATR and the hour's 1m turnover for each Wall's distance and absorb time (PRD §6)
      const market = wallMarketContext(shownRef.current, tfMs(tfRef.current));
      bookClient.frame({ from: Math.min(top, bottom), to: Math.max(top, bottom), heightPx: height, tickSize: tick, ...market });
    };
    const timer = setInterval(request, DEFAULTS.book.strip.redrawMs);
    return () => {
      clearInterval(timer);
      offVisibility();
      bookClient.onFrame(() => {});
      bookClient.onStatus(() => {});
      setImbalance(null);
    };
  }, [symbol, bookShow, bookActive, bookClient, stripHover, wallAlertOffer]);

  // Order book heatmap (PRD §6 «Тепловая карта стакана во времени»): the worker keeps a column a second; once a second
  // the page asks it for the averages of the candles from the left edge of the view on and redraws the primitive
  useEffect(() => {
    const primitive = heatmapRef.current;
    const chart = chartRef.current;
    const container = containerRef.current;
    if (!primitive || !chart || !container || !bookClient) return;
    primitive.setShown(heatmap);
    primitive.setFrame(null);
    container.dataset.heatmap = heatmap ? "on" : "off";
    for (const key of ["heatmapStep", "heatmapColumns", "heatmapSince", "heatmapCandles", "heatmapDrawn", "heatmapLabel"] as const) container.dataset[key] = "";
    if (!heatmap) return;
    const candleMs = tfMs(tf);
    bookClient.onHeatmap((frame) => {
      // a reply to a request made for the previous timeframe is bucketed by its candles
      if (frame.symbol !== symbol || frame.tfMs !== candleMs) return;
      primitive.setFrame(frame);
      // Read by the e2e tests: the heatmap itself is drawn on the canvas
      container.dataset.heatmapStep = String(frame.step);
      container.dataset.heatmapColumns = String(frame.columns);
      container.dataset.heatmapSince = frame.since === null ? "" : String(frame.since);
      container.dataset.heatmapCandles = frame.candles.map((c) => `${c.t}:${c.samples}`).join(" ");
    });
    const request = () => {
      if (document.hidden) return;
      const { cells, label } = primitive.drawn;
      container.dataset.heatmapDrawn = `${cells}:${label ? "label" : ""}`;
      container.dataset.heatmapLabel = label ? `${label.left}:${label.right}` : "";
      const tick = tickSizeRef.current?.symbol === symbol ? tickSizeRef.current.tickSize : null;
      // Δ_hm is fixed at the first column in ticks of the symbol: nothing is asked before the tickSize is known
      if (tick === null) return;
      const range = chart.timeScale().getVisibleRange();
      const fromT = range ? Number(range.from) * 1000 : -Infinity;
      bookClient.heatmap({ tfMs: candleMs, offsetMs: clockOffsetRef.current, fromT, tickSize: tick });
    };
    request();
    const timer = setInterval(request, DEFAULTS.book.heatmap.redrawMs);
    return () => {
      clearInterval(timer);
      bookClient.onHeatmap(() => {});
    };
  }, [symbol, tf, heatmap, bookActive, bookClient]);

  // Hover tooltip of the strip (PRD §6 «Отрисовка»): price range, USDT and coins of the bin; for a Wall its age,
  // distance and absorb time
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series || !bookShow) return;
    const onMove = (param: MouseEventParams<Time>) => {
      const frame = bookFrameRef.current;
      const point = param.point;
      const paneWidth = chart.timeScale().width();
      const price = point ? series.coordinateToPrice(point.y) : null;
      if (!frame || !point || price === null || param.paneIndex !== 0 || point.x < paneWidth - DEFAULTS.book.strip.widthPx || point.x > paneWidth) {
        stripHover.over(null);
        return;
      }
      stripHover.move({ x: point.x, y: point.y, price }, frame, wallAlertOffer);
    };
    chart.subscribeCrosshairMove(onMove);
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      stripHover.clear();
    };
  }, [symbol, bookShow, stripHover, wallAlertOffer]);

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

  // Right-edge labels (PRD §5 «Отрисовка»): the period levels sit at the right edge of the candle area, left of the
  // order book strip while it is shown; the Fib labels and the heatmap's «история с …» move further left while the
  // levels are on, so they never run into them
  const htfOn = htfLevels !== "off";
  useEffect(() => {
    const strip = bookShow ? DEFAULTS.book.strip.widthPx : 0;
    htfRef.current?.setLabelInset(strip);
    const beside = strip + (htfOn ? DEFAULTS.levels.style.labelColumnPx : 0);
    fibRef.current?.setLabelInset(beside);
    heatmapRef.current?.setLabelInset(beside);
    // the plan's labels stand left of the trigger candle, often the last one: right where the Fib labels are
    planRef.current?.setLabelInset(beside + (fibShow ? DEFAULTS.fib.labelColumnPx : 0));
    slopingRef.current?.setLabelInset(beside + (fibShow ? DEFAULTS.fib.labelColumnPx : 0));
    structureRef.current?.setLabelInset(beside + (fibShow ? DEFAULTS.fib.labelColumnPx : 0));
    pullbackRef.current?.setLabelInset(beside + (fibShow ? DEFAULTS.fib.labelColumnPx : 0));
  }, [bookShow, htfOn, fibShow]);

  // Higher-timeframe period levels (PRD §5 Layer 1): their own HTF kline stream and REST history while shown; a switch
  // only swaps the stream and redraws from the cache when this timeframe was seen before; «Выкл» clears every line
  useEffect(() => {
    const primitive = htfRef.current;
    const container = containerRef.current;
    if (!primitive || !container) return;
    container.dataset.htf = htfLevels;
    container.dataset.htfLevels = "";
    container.dataset.htfPeriod = "";
    container.dataset.htfZones = "";
    primitive.setFrame(null);
    htfModelRef.current = null;
    if (htfLevels === "off") return;
    const controller = new AbortController();
    const feed = new HtfLevelsFeed({
      symbol, htf: htfLevels, stream: browserWsManager(), cache: htfCache,
      fetchKlines: (tf, limit, endTime) => fetchKlines(symbol, tf, limit, controller.signal, endTime),
      now: () => Date.now() + clockOffsetRef.current,
      tickSize: () => (tickSizeRef.current?.symbol === symbol ? tickSizeRef.current.tickSize : null),
      fibZone: () => fibZoneRef.current,
      onChange: (model) => {
        htfModelRef.current = model;
        primitive.setFrame(model && { htf: model.htf, lines: model.lines, zones: model.zones });
        // «lo-hi:R:7[:broken]» per shown HTF Zone
        container.dataset.htfZones = model
          ? model.zones.map((z) => `${z.lo}-${z.hi}:${z.role}:${z.strength}${z.broken ? ":broken" : ""}`).join(" ") : "";
        // Read by the e2e tests: the lines themselves are drawn on the canvas
        container.dataset.htfLevels = model
          ? model.lines.map((l) => `${l.kind}:${l.price}${l.kind === "POC" ? (l.touched ? ":touched" : ":naked") : ""}`).join(" ") : "";
        container.dataset.htfPeriod = model ? `${model.levels.prevT}:${model.levels.curT}` : "";
      },
    });
    feed.start();
    return () => {
      controller.abort();
      feed.stop();
    };
  }, [symbol, htfLevels, htfCache]);

  // The 4h Sloping Lines: their own 4h candles while shown, the same lines on every timeframe
  useEffect(() => {
    const primitive = slopingRef.current;
    const container = containerRef.current;
    if (!primitive || !container) return;
    const show = (lines: readonly SlopingLine[]) => {
      slopingLinesRef.current = { symbol, lines };
      primitive.setLines(lines);
      // Read by the e2e tests: the lines themselves are drawn on the canvas
      container.dataset.sloping = lines.map((l) => `${l.edge}:${l.touches}${l.brokenAt === null ? "" : l.left ? ":left" : ":broken"}`).join(" ");
    };
    show([]);
    if (!slopingLines) return;
    const controller = new AbortController();
    const feed = new SlopingFeed({
      symbol, stream: browserWsManager(), onChange: show,
      fetchKlines: (tf, limit, endTime) => fetchKlines(symbol, tf, limit, controller.signal, endTime),
    });
    feed.start();
    return () => {
      controller.abort();
      feed.stop();
      show([]);
      lineHover.set(null);
    };
  }, [symbol, slopingLines, lineHover]);

  // «Структура»: 15m, 1h, 4h and 1d candles of its own while shown, the same levels on every timeframe
  useEffect(() => {
    const primitive = structureRef.current;
    const container = containerRef.current;
    if (!primitive || !container) return;
    const show = (model: StructureModel | null) => {
      structureModelRef.current = model && { symbol, model };
      primitive.setLevels(model);
      structureText.set(model && contextText(model.context));
      // Read by the e2e tests: the levels themselves are drawn on the canvas
      container.dataset.structure = model ? [
        ...model.equals.map((l) => `equal:${l.edge}:${l.price}${l.swept ? ":swept" : ""}`),
        ...model.breaks.map((b) => `bos:${b.dir === 1 ? "up" : "down"}:${b.price}`), ...model.blocks.map((b) => `block:${b.edge}:${b.lo}-${b.hi}`),
      ].join(" ") : "";
    };
    show(null);
    if (!structureLayer) return;
    const controller = new AbortController();
    const feed = new StructureFeed({
      symbol, stream: browserWsManager(), onChange: show,
      fetchKlines: (tf, limit, endTime) => fetchKlines(symbol, tf, limit, controller.signal, endTime),
    });
    feed.start();
    return () => {
      controller.abort();
      feed.stop();
      show(null);
      lineHover.set(null);
    };
  }, [symbol, structureLayer, lineHover, structureText]);

  // «Откат импульса»: 1m candles of its own while shown, the same grid on every timeframe
  useEffect(() => {
    const primitive = pullbackRef.current;
    const container = containerRef.current;
    if (!primitive || !container) return;
    container.dataset.pullback = "";
    container.dataset.pullbackPhase = "";
    if (pullback === null) return;
    const controller = new AbortController();
    const feed = new PullbackFeed({
      symbol, mode: pullback, stream: browserWsManager(),
      tickSize: () => (tickSizeRef.current?.symbol === symbol ? tickSizeRef.current.tickSize : FALLBACK_TICK),
      fetchKlines: (tf, limit, endTime) => fetchKlines(symbol, tf, limit, controller.signal, endTime),
      onChange: (grid) => {
        primitive.setGrid(grid ?? "none");
        // Read by the e2e tests: the grid itself is drawn on the canvas
        container.dataset.pullback = grid ? `${grid.a.price}>${grid.b.price} ${grid.levels.map((l) => `${l.k}:${l.price}`).join(" ")}` : "none";
        container.dataset.pullbackPhase = grid ? phaseText(grid) : "";
      },
    });
    feed.start();
    return () => {
      controller.abort();
      feed.stop();
      primitive.setGrid(null);
      container.dataset.pullback = "";
      container.dataset.pullbackPhase = "";
      lineHover.set(null);
    };
  }, [symbol, pullback, lineHover]);

  // tickSize of the symbol drives the price axis precision; until it is there the axis keeps lightweight-charts' default
  useEffect(() => loadTickSize(symbol, (tickSize) => {
    seriesRef.current?.applyOptions({ priceFormat: priceFormatFromTickSize(tickSize) });
    tickSizeRef.current = { symbol, tickSize };
    bookClientRef.current?.setTickSize(symbol, tickSize);
    callbacks.current.onTickSize?.(symbol, tickSize);
    rebuildFibRef.current();
    rebuildVwapRef.current();
  }), [symbol]);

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
      container.dataset.bars = String(candles.length);
      container.dataset.key = `${symbol}|${tf}`;
      container.dataset.source = source;
      drawVolumeRef.current(true);
      renderOiRef.current();
      rebuildFibRef.current();
      rebuildVwapRef.current();
      drawMarkersRef.current();
    };
    const setForming = (candle: Candle | undefined) => {
      formingRef.current = candle ?? null;
      refreshPriceLineRef.current();
    };

    // Instant switch: the cached series is drawn at once, fresh data replaces it when the history arrives
    const seed = cache.get(symbol, tf);
    if (seed) {
      show(seed, "cache");
      timeScale.setVisibleLogicalRange(defaultLogicalRange(seed.length, reserveRef.current()));
      // A cached candle that has closed since is no longer the forming one: no countdown until fresh data arrives
      const last = seed.at(-1);
      setForming(last && Date.now() + clockOffsetRef.current < last.t + tfMs(tf) ? last : undefined);
    } else {
      series.setData([]);
      shownRef.current = [];
      drawVolumeRef.current(true);
      renderOiRef.current();
      rebuildFibRef.current();
      rebuildVwapRef.current();
      container.dataset.bars = "0";
      container.dataset.key = "";
      drawMarkersRef.current();
      setForming(undefined);
    }

    const feed = new CandleFeed({
      symbol, tf,
      stream: browserWsManager(),
      fetchHistory: (limit, endTime) => fetchKlines(symbol, tf, limit, controller.signal, endTime),
      onSnapshot: (candles) => {
        show(candles, "network");
        timeScale.setVisibleLogicalRange(defaultLogicalRange(candles.length, reserveRef.current()));
        const last = candles[candles.length - 1];
        applyScrollRef.current();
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
        rebuildFibRef.current();
        drawMarkersRef.current();
        container.dataset.bars = String(feed.candles()?.length ?? 0);
        setForming(candle);
        callbacks.current.onLastCandle?.(candle);
      },
      onStatus: (status) => {
        feedLiveRef.current = status === "live";
        callbacks.current.onStatus?.(status);
      },
    });
    // Scrolling near the left edge pages in older history (PRD §5 step 5)
    const onRange = (range: { from: number } | null) => {
      if (range && range.from < DEFAULTS.chart.olderTriggerBars) void feed.loadOlder();
    };
    timeScale.subscribeVisibleLogicalRangeChange(onRange);
    loadOlderRef.current = (until) => feed.loadOlder(until);
    feed.start();
    return () => {
      loadOlderRef.current = async () => false;
      timeScale.unsubscribeVisibleLogicalRangeChange(onRange);
      const candles = feed.candles();
      if (candles) cache.put(symbol, tf, candles);
      controller.abort();
      feed.stop();
    };
  }, [symbol, tf, cache]);

  const onPlanLine = usePlanLines({ containerRef, chartRef, seriesRef, planRef, symbol, tf, reversal, tickSizeOf });
  const calculatorArmed = useCalculatorClicks({
    containerRef, chartRef, seriesRef, symbol, tf, calculator, tickSizeOf, now: () => Date.now() + clockOffsetRef.current,
    candles: () => (containerRef.current?.dataset.key === `${symbol}|${tf}` ? shownRef.current : []),
  });
  const alertOverlay = useAlertLines({
    containerRef, chartRef, seriesRef, linesRef: alertLinesRef, symbol, tf, alerts,
    round: (price) => roundToTick(price, tickSizeOf(symbol)), covered: (x, y) => calculatorArmed() || onPlanLine(x, y),
  });
  const levelButton = useLevelAlert({
    containerRef, chartRef, seriesRef, symbol, tf, alerts, reservedPx: bookShow ? DEFAULTS.book.strip.widthPx : 0,
    // as drawn; only the middle of a period can lie between two ticks
    levels: () => [...(planRef.current?.levels() ?? []), ...(fibRef.current?.levels() ?? []), ...(htfRef.current?.levels() ?? [])]
      .map((level) => ({ ...level, price: roundToTick(level.price, tickSizeOf(symbol)) })),
  });

  const [, volumeTop = 0, oiTop = 0] = tops.split(",").map(Number);
  return (
    <div className="relative h-full w-full">
      {/* isolate: the pane separators have z-index 50 and would take the clicks of the cards and panels above the chart */}
      <div ref={containerRef} className="isolate h-full w-full" data-testid="candle-chart" />
      {bookShow && (
        <BookHeader
          right={scaleWidth} chosen={bookSource} shown={shownSource?.symbol === symbol ? shownSource.source : null}
          onChange={book?.onSourceChange}
        />
      )}
      {bookShow && <BookTooltip store={stripHover} symbol={symbol} tape={tape} alerts={alerts} />}
      <HintMarkerTooltip store={hintHover} />
      <LineTooltip store={lineHover} />
      {jump && (
        <div
          role="status" className="absolute left-1/2 top-2 z-10 flex -translate-x-1/2 items-center gap-2 rounded border border-border bg-background/95 px-2 py-1 text-xs shadow"
          data-testid="chart-jump" data-failed={jump.failed}
        >
          {jump.failed ? `История до ${formatCrosshairTime(jump.target.t / 1000)} не загружена` : `Загружаю историю до ${formatCrosshairTime(jump.target.t / 1000)}…`}
          {jump.failed && (
            <button type="button" className="underline hover:text-foreground" onClick={() => { scrollRef.current = jump.target; applyScrollRef.current(); }}>
              Повторить
            </button>
          )}
        </div>
      )}
      {levelButton}
      {alertOverlay}
      {/* below the «данные устарели» badge */}
      <div className="pointer-events-none absolute left-2 top-8 z-10 flex gap-3 text-xs">
        {vwapShow && <VwapLegend readout={vwapReadout?.key === `${symbol}|${tf}` ? vwapReadout : null} />}
        <StructureLegend store={structureText} />
      </div>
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

const coins = (usdt: number, price: number) => {
  const q = usdt / price;
  return q >= 100 ? Math.round(q).toLocaleString("ru-RU") : Number(q.toPrecision(3)).toLocaleString("ru-RU");
};

// Tooltip of a strip bin (PRD §6): range, USDT and coins per side, and for a Wall «живёт», distance and absorb time.
// It follows the pointer and each new frame on its own, so neither re-renders the chart. On a Wall it stands still and
// takes the pointer while it has an «Алерт» button, which puts a Price Alert on the Wall (PRD §13.4)
function BookTooltip({ store, symbol, tape, alerts }: { store: StripHoverStore; symbol: string; tape?: TapeStore; alerts?: UseAlerts }) {
  const hover = useStripHover(store);
  const bin = hover?.frame.symbol === symbol ? hover.frame.bins.find((b) => hover.price >= b.from && hover.price < b.to) : undefined;
  const offered = hover?.frame.symbol === symbol ? hover.alert : null;
  const alertPrice = offered && alerts && !alerts.taken.has(offered.price) ? offered.price : null;
  if (!hover || (!bin && alertPrice === null)) return null;
  const base = symbol.replace(/USDT$|USDC$/, "");
  const mid = bin ? (bin.from + bin.to) / 2 : 0;
  const walls = hover.frame.walls.filter((w) => w.from === bin?.from);
  const sides = !bin ? [] : [
    { side: "bid" as const, label: "Покупки", usdt: bin.bidUsdt, color: "text-[#26a69a]" },
    { side: "ask" as const, label: "Продажи", usdt: bin.askUsdt, color: "text-[#ef5350]" },
  ].filter((s) => s.usdt > 0);
  return (
    <div
      className={`${alertPrice === null ? "pointer-events-none" : ""} absolute z-20 rounded border border-border bg-background/95 px-2 py-1 text-[11px] leading-4 shadow`}
      style={{ right: `calc(100% - ${hover.x - 8}px)`, top: Math.max(0, hover.y - 12) }}
      onMouseEnter={() => store.hold(true)} onMouseLeave={() => store.hold(false)}
      data-testid="book-tooltip"
    >
      {bin && <div className="text-muted-foreground">{bin.from} – {bin.to}</div>}
      {sides.map((s) => {
        const wall = walls.find((w) => w.side === s.side);
        return (
          <div key={s.side}>
            <span className={s.color}>{s.label}</span> {formatUsdt(s.usdt)} USDT · {coins(s.usdt, mid)} {base}
            {wall && (
              <div data-testid="book-tooltip-wall">
                {wall.confirmed ? "Плотность" : "Плотность (новая)"}, живёт {Math.round(wall.ageSec)} с · {wall.distPct.toFixed(2)}%
                {wall.distAtr !== null && ` · ${wall.distAtr.toFixed(1)} ATR`}
                {wall.absorbSec !== null && ` · поглощение ${formatAbsorb(wall.absorbSec)}`}
                {wall.pulls > 0 && ` · ${pullsText(wall.pulls)} за ${DEFAULTS.book.wall.repeat.windowMin} мин`}
                {tape?.symbol === symbol && ` · исполнено за 1 мин ${formatUsdt(tape.tape.filled(wall.side, wall.from, wall.to, fillNow()))}`}
              </div>
            )}
          </div>
        );
      })}
      {alerts && alertPrice !== null && (
        <AlertButton price={alertPrice} alerts={alerts} className="ml-auto mt-1" onCreated={() => store.clear()} testId="wall-alert" />
      )}
    </div>
  );
}

const SOURCES: { source: BookSource; label: string }[] = [
  { source: "bybit", label: "Bybit" }, { source: "binance", label: "Binance" }, { source: "sum", label: "Сумма" },
];

// Book Source switch in the header of the order book strip (PRD §6): Bybit / Binance / Сумма, saved in settings.
// It must stay one line (`headerPx`) within the strip's width, so the fall-back to Binance is «Σ → Binance»
function BookHeader({ right, chosen, shown, onChange }: {
  right: number; chosen: BookSource; shown: BookSource | null; onChange?: (source: BookSource) => void;
}) {
  const fallback = chosen === "sum" && shown === "binance";
  return (
    <div
      className="absolute top-0 z-10 flex justify-end gap-0.5 p-0.5 text-[10px]" style={{ right, width: DEFAULTS.book.strip.widthPx }}
      data-testid="book-source" data-chosen={chosen} data-shown={shown ?? ""}
    >
      {SOURCES.map(({ source, label }) => {
        const on = source === chosen;
        return (
          <button
            key={source} type="button" aria-pressed={on} disabled={!onChange} onClick={() => onChange?.(source)}
            title={on && fallback ? "Символа нет на Bybit: показан стакан Binance" : `Источник стакана: ${label}`}
            aria-label={on && fallback ? "Сумма → Binance" : undefined}
            className={`rounded border px-1 leading-4 whitespace-nowrap ${on ? "border-[#26a69a] text-[#26a69a]" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            data-testid={`book-source-${source}`}
          >
            {on && fallback ? "Σ → Binance" : label}
          </button>
        );
      })}
    </div>
  );
}

const ANCHOR_TEXT: Record<VwapAnchorState, string> = {
  manual: "от свечи", leg: "от колена", noLeg: "колено не найдено", tooOld: `якорь старше ${Math.round(DEFAULTS.vwap.oneMinuteBars / 60)} ч`, loading: "загрузка",
};

/** Identity of an array for the rebuild checks: the candle and hint arrays are replaced, never changed in place. */
const ids = new WeakMap<readonly unknown[], number>();
let nextId = 1;
function inputId(items: readonly unknown[]): number {
  let id = ids.get(items);
  if (id === undefined) { id = nextId++; ids.set(items, id); }
  return id;
}

// «D1 ▲ · 4ч ▼ · discount 32%» of the layer «Структура», beside the VWAP values
function StructureLegend({ store }: { store: HoverStore<string> }) {
  const text = useSyncExternalStore(store.subscribe, store.get, () => null);
  return text && <span style={{ color: DEFAULTS.levels.structure.style.equal }} data-testid="structure-legend">{text}</span>;
}

// Values of the two VWAP lines, top left of the main pane, in their line colours
function VwapLegend({ readout }: { readout: VwapReadout | null }) {
  const fmt = (v: number | null) => (v === null || !readout ? "—" : String(roundToTick(v, readout.tick)));
  const anchorShown = readout?.anchor === "manual" || readout?.anchor === "leg";
  return (
    <div className="flex gap-3" data-testid="vwap-legend">
      <span style={{ color: DEFAULTS.vwap.style.session }}>VWAP сессии {fmt(readout?.session ?? null)}</span>
      <span style={{ color: DEFAULTS.vwap.style.anchored }}>
        AVWAP {readout ? (anchorShown ? `${ANCHOR_TEXT[readout.anchor]} ${fmt(readout.anchored)}` : ANCHOR_TEXT[readout.anchor]) : "—"}
      </span>
    </div>
  );
}
