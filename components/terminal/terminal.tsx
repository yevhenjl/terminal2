"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CandleChart } from "@/components/chart/candle-chart";
import type { ChartCalculator } from "@/components/chart/use-calculator-clicks";
import { StaleFrame } from "@/components/chart/stale-frame";
import { HintHistory } from "@/components/hints/hint-history";
import { HintToasts } from "@/components/hints/hint-toasts";
import { RecommendedButton } from "@/components/recommended/recommended-button";
import { RecommendedPanel } from "@/components/recommended/recommended-panel";
import { CalculatorCard } from "@/components/reversal/calculator-card";
import { ReversalPanel } from "@/components/reversal/reversal-panel";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { AssetList } from "@/components/terminal/asset-list";
import { GapBanner } from "@/components/terminal/gap-banner";
import { RestBanner } from "@/components/terminal/rest-banner";
import { AppTitle, TopBar } from "@/components/terminal/top-bar";
import { TradeTape } from "@/components/terminal/trade-tape";
import { useAlerts } from "@/lib/alerts/use-alerts";
import { useTapeStore } from "@/lib/tape/use-tape";
import type { FeedStatus } from "@/lib/chart/candle-feed";
import { chartFromSearch } from "@/lib/chart/chart-link";
import { momentFromSearch, type ChartMoment } from "@/lib/chart/moment";
import { isEditableTarget, tfForHotkey } from "@/lib/chart/hotkeys";
import { precisionFromTickSize } from "@/lib/chart/price-format";
import { isStale } from "@/lib/chart/stale";
import { useFocusReport } from "@/lib/focus/use-focus-report";
import { hintMoment } from "@/lib/hints/markers";
import { useHints } from "@/lib/hints/use-hints";
import { useSignalNotifications } from "@/lib/notify/use-signal-notifications";
import { useLiveTicker } from "@/lib/chart/use-live-ticker";
import { useBrowserClock, useHealth } from "@/lib/health/use-health";
import { setBookWalls } from "@/lib/reversal/book-walls";
import { PlanEdits } from "@/lib/reversal/plan-lines";
import { useCalculator } from "@/lib/reversal/use-calculator";
import { bookContextOf, recordOf, recordTrade } from "@/lib/trades/client";
import { useSettings, type UseSettings } from "@/lib/settings/use-settings";
import type { SoundKind } from "@/lib/notify/filter";
import type { BookFrame } from "@/lib/book/order-book";
import type { BreakoutRow } from "@/lib/screener/events";
import { activeCount, signalBadges } from "@/lib/signals/signal-store";
import { useSignalHistory } from "@/lib/signals/use-signal-history";
import { useInPlay, useWaking, useRating, useSignals } from "@/lib/stream/use-server-stream";
import type { Candle, Hint, Settings, Side, Signal, TF, ReversalPlan } from "@/lib/types";
import { DEFAULTS } from "@/config/defaults";
import { nextHtfLevels } from "@/lib/levels/period";
import { browserWsManager } from "@/lib/ws/browser-manager";
import { readLastPanel, writeLastPanel, type PanelId } from "@/lib/view-state";

// The symbol and timeframe the trader left on come from the server settings (PRD §5); the terminal
// is drawn only once they are known, so the chart never opens on the defaults and then jumps.
export function Terminal() {
  const { settings, loadFailed, saveError, update } = useSettings();
  // A trade of a backtest opens its coin at the moment of its Signal (PRD §12.5), on 5m: the trade was entered there
  const [moment] = useState(() => (typeof window === "undefined" ? null : momentFromSearch(window.location.search)));
  // A Telegram message opens its coin on its timeframe (PRD §13.2)
  const [link] = useState(() => (typeof window === "undefined" ? null : moment ? { symbol: moment.symbol, tf: "5m" as const } : chartFromSearch(window.location.search)));
  const [opened, setOpened] = useState(link === null);
  const loaded = settings !== null;
  useEffect(() => {
    if (!link || !loaded) return;
    update({ lastSymbol: link.symbol, ...(link.tf && { defaultTf: link.tf }) });
    window.history.replaceState(null, "", window.location.pathname); // a reload shows the market now
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the chart must not open on the last symbol first
    setOpened(true);
  }, [link, loaded, update]);
  if (!settings || !opened) return <TerminalSkeleton />;
  return <TerminalView settings={settings} loadFailed={loadFailed} saveError={saveError} update={update} moment={moment} />;
}

// The layout zones without data, so the page has its shape while the settings load
function TerminalSkeleton() {
  return (
    <div className="flex h-screen min-h-0 w-full flex-col overflow-hidden">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4" data-testid="top-bar">
        <AppTitle />
      </header>
      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1" data-testid="main-chart" aria-label="График" />
        <aside className="w-80 shrink-0 border-l border-border" data-testid="right-column" aria-label="Активы" />
      </div>
    </div>
  );
}

interface TerminalViewProps {
  settings: Settings;
  loadFailed: boolean;
  saveError: string | null;
  update: UseSettings["update"];
  /** The Signal of a backtest's trade the page was opened at. */
  moment: ChartMoment | null;
}

// Layout shell of PRD §4: top bar 48 px, main chart area, right column 320 px
function TerminalView({ settings, loadFailed, saveError, update, moment }: TerminalViewProps) {
  const [status, setStatus] = useState<FeedStatus>("connecting");
  // The server holds the last symbol and timeframe; a switch is written back (PRD §5)
  const symbol = settings.lastSymbol;
  const tf = settings.defaultTf;
  const setTf = useCallback((next: TF) => update({ defaultTf: next }), [update]);
  const setSymbol = useCallback((next: string) => update({ lastSymbol: next }), [update]);
  const setFavorites = useCallback((next: string[]) => update({ favorites: next }), [update]);
  const [lastCandle, setLastCandle] = useState<Candle | null>(null);
  // The header shows the last candle's price: forget the old symbol's while the new one loads
  const openSymbol = (next: string) => {
    if (next === symbol) return;
    setSymbol(next);
    setLastCandle(null);
  };
  const [panel, setPanel] = useState(readLastPanel); // view state: the panel that was open when the page was left
  const showPanel = useCallback((next: PanelId | null) => { setPanel(next); writeLastPanel(next); }, []);
  const openPanel = useCallback(() => showPanel("settings"), [showPanel]);
  const closePanel = useCallback(() => showPanel(null), [showPanel]);
  // «Рекомендуемые» and the gear share the space over the chart: one panel at a time
  const toggleRecommended = useCallback(() => showPanel(panel === "recommended" ? null : "recommended"), [panel, showPanel]);
  const { impulses, hourMoves, breakouts, reversals, endedPlans, warmup, pulse } = useSignals();
  const rating = useRating();
  const inPlay = useInPlay();
  const waking = useWaking();
  const signalHistory = useSignalHistory(settings);
  const badges = useMemo(() => signalBadges(impulses, breakouts), [impulses, breakouts]);
  // The Breakout the trader opened from «Рекомендуемые» (PRD §10.4): its level is drawn dashed while its symbol is
  // shown, following the live row («Готовится» moves with H_N); once the row is gone, the level of the click stays
  const [opened, setOpened] = useState<{ symbol: string; price: number; side: Side } | null>(null);
  const liveRow = opened ? breakouts.find((b) => b.symbol === opened.symbol && b.side === opened.side) : undefined;
  const level = opened && liveRow ? { ...opened, price: liveRow.level } : opened;
  const openBreakout = useCallback((row: Pick<BreakoutRow, "symbol" | "level" | "side">, nextTf: TF) => {
    setOpened({ symbol: row.symbol, price: row.level, side: row.side });
    if (row.symbol !== symbol) setLastCandle(null);
    if (row.symbol !== symbol || nextTf !== tf) update({ lastSymbol: row.symbol, defaultTf: nextTf });
  }, [symbol, tf, update]);
  // Sound and browser notification for new Signals (PRD §13.1); a click on the notification opens the symbol,
  // a Breakout on 5m with its level, as a click in «Рекомендуемые» does
  const openSignal = useCallback((signal: Signal) => {
    if (signal.kind === "breakout15m" && signal.level !== undefined) openBreakout({ symbol: signal.symbol, level: signal.level, side: signal.side }, "5m");
    else if (signal.symbol !== symbol) { setLastCandle(null); update({ lastSymbol: signal.symbol }); }
  }, [openBreakout, symbol, update]);
  const player = useSignalNotifications(settings, openSignal);
  const testSound = useCallback((kind: SoundKind, volume: number) => { player.unlock(); player.play(kind, volume); }, [player]);
  // `M` and the top-bar button switch the signal sounds (PRD §4); the latest `notify` is read through a ref, so two
  // quick presses do not both start from the same old value
  const notifyRef = useRef(settings.notify);
  useEffect(() => { notifyRef.current = settings.notify; }, [settings.notify]);
  const toggleSound = useCallback(() => {
    const next = { ...notifyRef.current, sound: !notifyRef.current.sound };
    notifyRef.current = next;
    update({ notify: next });
  }, [update]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyM" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      toggleSound();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSound]);
  // `F` and the top-bar «Фибо» button show and hide the Fib grid (PRD §4); saved on the server like the sound
  const fibShowRef = useRef(settings.fibShow);
  useEffect(() => { fibShowRef.current = settings.fibShow; }, [settings.fibShow]);
  const toggleFib = useCallback(() => {
    fibShowRef.current = !fibShowRef.current;
    update({ fibShow: fibShowRef.current });
  }, [update]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyF" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      toggleFib();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleFib]);
  // `Z` and the top-bar «Колено» button switch the Fib anchor candle / Swing Leg (PRD §7), saved like `F`
  const fibAnchorRef = useRef(settings.fibAnchor);
  useEffect(() => { fibAnchorRef.current = settings.fibAnchor; }, [settings.fibAnchor]);
  const toggleFibAnchor = useCallback(() => {
    fibAnchorRef.current = fibAnchorRef.current === "swingLeg" ? "candle" : "swingLeg";
    update({ fibAnchor: fibAnchorRef.current });
  }, [update]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyZ" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      toggleFibAnchor();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleFibAnchor]);
  // `V` and the top-bar «VWAP» button show both VWAP lines (PRD §5), saved like `F`
  const vwapRef = useRef(settings.vwap);
  useEffect(() => { vwapRef.current = settings.vwap; }, [settings.vwap]);
  const toggleVwap = useCallback(() => {
    vwapRef.current = { ...vwapRef.current, session: !vwapRef.current.session };
    update({ vwap: vwapRef.current });
  }, [update]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyV" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      toggleVwap();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleVwap]);
  // `B` and the top-bar «Стакан» button show and hide the order book strip (PRD §4, §6), saved like `F`
  const bookShowRef = useRef(settings.bookShow);
  useEffect(() => { bookShowRef.current = settings.bookShow; }, [settings.bookShow]);
  const toggleBook = useCallback(() => {
    bookShowRef.current = !bookShowRef.current;
    update({ bookShow: bookShowRef.current });
  }, [update]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyB" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      toggleBook();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleBook]);
  // `T` and the top-bar «Карта» button show and hide the order book heatmap of the shown timeframe (PRD §4, §6)
  const heatmapRef = useRef(settings.heatmap);
  useEffect(() => { heatmapRef.current = settings.heatmap; }, [settings.heatmap]);
  const toggleHeatmap = useCallback(() => {
    heatmapRef.current = { ...heatmapRef.current, [tf]: !heatmapRef.current[tf] };
    update({ heatmap: heatmapRef.current });
  }, [update, tf]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyT" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      toggleHeatmap();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleHeatmap]);
  // The top-bar «Наклонные» button shows the 4h Sloping Lines, saved like `F`
  const slopingRef = useRef(settings.slopingLines);
  useEffect(() => { slopingRef.current = settings.slopingLines; }, [settings.slopingLines]);
  const toggleSloping = useCallback(() => {
    slopingRef.current = !slopingRef.current;
    update({ slopingLines: slopingRef.current });
  }, [update]);
  // The top-bar «Структура» button, the same way
  const structureRef = useRef(settings.structureLayer);
  useEffect(() => { structureRef.current = settings.structureLayer; }, [settings.structureLayer]);
  const toggleStructure = useCallback(() => {
    structureRef.current = !structureRef.current;
    update({ structureLayer: structureRef.current });
  }, [update]);
  // `L` cycles the higher-timeframe levels 4ч → 1д → 1н → Выкл (PRD §5); the header switch picks one; saved like `F`
  const htfLevelsRef = useRef(settings.htfLevels);
  useEffect(() => { htfLevelsRef.current = settings.htfLevels; }, [settings.htfLevels]);
  const setHtfLevels = useCallback((htfLevels: Settings["htfLevels"]) => {
    htfLevelsRef.current = htfLevels;
    update({ htfLevels });
  }, [update]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyL" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      setHtfLevels(nextHtfLevels(htfLevelsRef.current));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setHtfLevels]);
  // `X` and a click on the verdict show and hide the plan of a Reversal Setup (PRD §4, §10.7), saved like `F`
  const planShowRef = useRef(settings.reversalPlan);
  useEffect(() => { planShowRef.current = settings.reversalPlan; }, [settings.reversalPlan]);
  const togglePlan = useCallback(() => {
    planShowRef.current = !planShowRef.current;
    update({ reversalPlan: planShowRef.current });
  }, [update]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyX" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      togglePlan();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlan]);
  // An Impulse row opens its coin with the plan visible (PRD §10.2)
  const openImpulse = (next: string) => {
    openSymbol(next);
    if (!planShowRef.current) togglePlan();
  };
  const reversalRow = reversals.find((r) => r.symbol === symbol) ?? null;
  const endedPlan = endedPlans.find((p) => p.symbol === symbol) ?? null;
  const [planEdits] = useState(() => new PlanEdits());
  // The manual position calculator (PRD §10.7, `Shift+click`): its plan stands in the place of the Setup's until Esc
  const { calculator, view: manual } = useCalculator({ symbol, edits: planEdits, riskUsdt: settings.riskUsdt, takerFeeBps: settings.takerFeeBps, exitMode: settings.exitMode });
  const reversal = useMemo(() => {
    if (!manual) return { row: reversalRow, ended: endedPlan, show: settings.reversalPlan, edits: planEdits };
    return { row: manual.row, ended: null, entry: manual.row ? null : manual.state.entry, show: true, edits: planEdits };
  }, [manual, reversalRow, endedPlan, settings.reversalPlan, planEdits]);
  // Book Source switch in the strip header (PRD §6), saved in settings
  const setBookSource = useCallback((bookSource: Settings["bookSource"]) => update({ bookSource }), [update]);
  const book = useMemo(
    () => ({ show: settings.bookShow, scale: settings.bookScale, source: settings.bookSource, rpi: settings.rpi, onSourceChange: setBookSource }),
    [settings.bookShow, settings.bookScale, settings.bookSource, settings.rpi, setBookSource],
  );
  // `Alt+Shift+click`: the anchor of this symbol, kept in settings (one per symbol, newest last); null forgets it
  const setVwapAnchor = useCallback((t: number | null) => {
    const others = vwapRef.current.anchors.filter((a) => a.symbol !== symbol);
    const anchors = t === null ? others : [...others, { symbol, t }].slice(-DEFAULTS.vwap.maxAnchors);
    if (t === null && others.length === vwapRef.current.anchors.length) return;
    vwapRef.current = { ...vwapRef.current, anchors };
    update({ vwap: vwapRef.current });
  }, [symbol, update]);
  const vwapManualT = settings.vwap.anchors.find((a) => a.symbol === symbol)?.t ?? null;
  const vwap = useMemo(() => ({
    show: settings.vwap.session, bands: settings.vwap.bands, manualT: vwapManualT, onAnchor: setVwapAnchor,
  }), [settings.vwap.session, settings.vwap.bands, vwapManualT, setVwapAnchor]);
  const fib = useMemo(() => ({
    show: settings.fibShow, orientation: settings.fibOrientation, anchor: settings.fibAnchor, forming: settings.fibForming,
    levels: settings.fibLevels,
  }), [settings.fibShow, settings.fibOrientation, settings.fibAnchor, settings.fibForming, settings.fibLevels]);
  // Focus (PRD §3): the one chart's symbol; the 2×2 layout (ticket 47) will report its four
  const focus = useMemo(() => [symbol], [symbol]);
  useFocusReport(focus);
  const ticker = useLiveTicker(symbol);
  // Big-trade tape of the shown symbol (PRD §8), from the same aggTrades as the header price
  const tape = useTapeStore(ticker, symbol);
  const health = useHealth();
  const browserClock = useBrowserClock();

  // Arrival time of the last kline event; a ref, so the ~4 events a second do not re-render the page
  const lastDataAt = useRef(0);
  const [stale, setStale] = useState(false);
  const markData = useCallback((at: number) => { lastDataAt.current = at; }, []);
  useEffect(() => {
    lastDataAt.current = Date.now(); // no data yet counts from the page load
    const timer = setInterval(() => setStale(isStale(Date.now(), lastDataAt.current)), 500);
    return () => clearInterval(timer);
  }, []);

  // Hints of the chart (PRD §11): cards, markers, history behind the bell
  // A quiet symbol may trade less often than every 5 s; its mark price still comes every second. So H16 asks for any data
  // on the market socket, while the yellow frame speaks of the candles alone
  const lastMarketDataAt = useCallback(
    () => Math.max(lastDataAt.current, browserWsManager().health().find((r) => r.route === "market")?.lastMessageAt ?? 0), [],
  );
  const hints = useHints({
    symbol, tf, settings, player, clockOffsetMs: browserClock?.offsetMs ?? 0, lastDataAt: lastMarketDataAt,
    filledBetween: (side, from, to, sinceMs, untilMs) => tape.tape.filledBetween(side, from, to, sinceMs, untilMs),
    nextFundingAt: () => ticker.snapshot().nextFundingTime,
    onOpen: openSymbol,
  });
  const { spreadBps, tickSize: hintsTickSize } = hints;
  const [priceStep, setPriceStep] = useState<{ symbol: string; precision: number } | null>(null);
  const onTickSize = useCallback((of: string, tickSize: string) => {
    hintsTickSize(of, tickSize);
    calculator.setTickSize(of, tickSize);
    setPriceStep({ symbol: of, precision: precisionFromTickSize(tickSize) });
  }, [hintsTickSize, calculator]);
  const manualArmed = manual?.state.sl === null;
  // the spread of the server's own plans while the rating has the symbol, else the page's
  const chartCalculator = useMemo((): ChartCalculator => ({
    armed: manualArmed,
    onEntry: (entry) => calculator.start({
      ...entry, spreadBps: rating?.rows.find((r) => r.symbol === entry.symbol)?.features.spreadBps ?? spreadBps(entry.symbol),
    }),
    onStop: (price) => calculator.setStop(price),
  }), [manualArmed, calculator, rating, spreadBps]);
  const lastBookFrame = useRef<BookFrame | null>(null);
  // «Записать» of the calculator: the plan, and what no archive will have of the order book of this moment
  const recordPlan = useCallback(
    (plan: ReversalPlan) => calculator.record(() => recordTrade(recordOf(symbol, plan, bookContextOf(lastBookFrame.current, symbol, spreadBps(symbol))))), [calculator, symbol, spreadBps],
  );
  const { candleClosed, toggleHidden: toggleHintsHidden, bookFrame: hintsBookFrame } = hints;
  const onBookFrame = useCallback((frame: BookFrame | null) => { lastBookFrame.current = frame; hintsBookFrame(frame); setBookWalls(frame?.status === "live" ? frame : null); }, [hintsBookFrame]);
  // Price Alerts (PRD §13.4): drawn and edited on the chart; one that fires is told whatever its symbol
  const alerts = useAlerts({ symbol, ticker, notify: settings.notify, player, clockOffsetMs: browserClock?.offsetMs ?? 0, onOpen: openSymbol });
  const onLastCandle = useCallback((candle: Candle) => {
    setLastCandle(candle);
    if (candle.closed) candleClosed();
  }, [candleClosed]);
  const toggleHints = useCallback(() => showPanel(panel === "hints" ? null : "hints"), [panel, showPanel]);
  // A click in the history opens the Hint's symbol and scrolls to its candle, on the timeframe that is shown
  const [scrollTo, setScrollTo] = useState<{ symbol: string; t: number } | null>(moment);
  const showHint = (hint: Hint) => {
    openSymbol(hint.symbol);
    setScrollTo({ symbol: hint.symbol, t: hintMoment(hint) });
  };
  // `H` hides and shows the cards, `Shift+H` opens and closes the history (PRD §4)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyH" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      if (e.shiftKey) toggleHints();
      else toggleHintsHidden();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleHints, toggleHintsHidden]);

  // Hotkeys 1–5 pick the timeframe (PRD §4)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const next = tfForHotkey({
        key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, targetIsEditable: isEditableTarget(e.target),
      });
      if (next) setTf(next);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setTf]);

  // `R` opens and closes «Рекомендуемые» (PRD §4); by key position, so К on the Russian layout works too
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyR" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      toggleRecommended();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleRecommended]);

  const clockOffset = browserClock?.warning ? browserClock.offsetMs : health?.clock.warning ? health.clock.offsetMs : null;

  return (
    <div className="flex h-screen min-h-0 w-full flex-col overflow-hidden">
      <TopBar
        symbol={symbol} tf={tf} onTfChange={setTf} onOpenSettings={openPanel} ticker={ticker} lastPrice={lastCandle?.c ?? null}
        pricePrecision={priceStep?.symbol === symbol ? priceStep.precision : undefined}
        status={status} clockOffsetMs={browserClock?.offsetMs ?? 0} clockWarningMs={clockOffset}
        soundOn={settings.notify.sound} onToggleSound={toggleSound} fibOn={settings.fibShow} onToggleFib={toggleFib}
        fibLegOn={settings.fibAnchor === "swingLeg"} onToggleFibAnchor={toggleFibAnchor}
        vwapOn={settings.vwap.session} onToggleVwap={toggleVwap} bookOn={settings.bookShow} onToggleBook={toggleBook}
        heatmapOn={settings.heatmap[tf]} onToggleHeatmap={toggleHeatmap}
        slopingOn={settings.slopingLines} onToggleSloping={toggleSloping}
        structureOn={settings.structureLayer} onToggleStructure={toggleStructure}
        htfLevels={settings.htfLevels} onHtfLevelsChange={setHtfLevels}
        onToggleHints={toggleHints} hintsOpen={panel === "hints"} hintsHidden={hints.hidden} onOpenContext={openSymbol}
      />
      {loadFailed && (
        <div className="shrink-0 bg-yellow-500/10 px-4 py-1 text-xs text-yellow-500" data-testid="settings-load-failed">
          Настройки сервера недоступны: показаны значения по умолчанию, изменения могут не сохраниться
        </div>
      )}
      {health && <RestBanner status={health.rest.status} retryAfterSec={health.rest.retryAfterSec} />}
      {health && <GapBanner gaps={health.screener.gaps} now={health.time} />}
      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1" data-testid="main-chart" aria-label="График">
          <CandleChart
            symbol={symbol} tf={tf} ticker={ticker} clockOffsetMs={browserClock?.offsetMs ?? 0} onStatus={setStatus} onLastCandle={onLastCandle} onData={markData}
            levelLine={level?.symbol === symbol ? level : null} cvdAnchor={settings.cvdAnchor} fib={fib} vwap={vwap} book={book} heatmap={settings.heatmap[tf]} heatmapRecord={Object.values(settings.heatmap).some(Boolean)}
            htfLevels={settings.htfLevels} slopingLines={settings.slopingLines} structureLayer={settings.structureLayer} pullback={settings.impulsePullback ? settings.impulseMode : null} tape={tape} alerts={alerts} reversal={reversal} calculator={chartCalculator}
            hints={hints.history} scrollTo={scrollTo} moment={moment} onBookStatus={hints.bookStatus} onBookFrame={onBookFrame} onChartReader={hints.chartReader} onTickSize={onTickSize}
          />
          <div className="pointer-events-none absolute left-2 top-14 z-10 flex w-88 flex-col gap-1.5">
            <ReversalPanel
              row={reversalRow} ended={endedPlan} show={settings.reversalPlan} replaced={manual !== null} onToggle={togglePlan} edits={planEdits}
              depositUsdt={settings.depositUsdt} weights={settings.reversalWeights?.weights} clockOffsetMs={browserClock?.offsetMs ?? 0}
            />
            {manual && (
              <CalculatorCard
                view={manual} edits={planEdits} depositUsdt={settings.depositUsdt} clockOffsetMs={browserClock?.offsetMs ?? 0}
                onRetry={() => calculator.retry()} onClose={() => calculator.cancel()} onRecord={recordPlan}
              />
            )}
            <HintToasts toasts={hints.toasts} symbol={symbol} history={signalHistory} onDismiss={hints.dismiss} onOpen={openSymbol} />
          </div>
          <StaleFrame stale={stale} />
          {panel === "settings" && <SettingsPanel settings={settings} saveError={saveError} onChange={update} onClose={closePanel} onTestSound={testSound} />}
          {panel === "hints" && (
            <HintHistory history={hints.history} hidden={hints.hidden} onToggleHidden={toggleHintsHidden} onSelect={showHint} onClose={closePanel} />
          )}
          {panel === "recommended" && (
            <RecommendedPanel
              impulses={impulses} hourMoves={hourMoves} breakouts={breakouts} reversals={reversals} warmup={warmup} rating={rating} inPlay={inPlay} waking={waking} history={signalHistory} activeSymbol={symbol}
              onSelect={openSymbol} onOpenImpulse={openImpulse} onOpenBreakout={openBreakout} onClose={closePanel}
            />
          )}
        </main>
        <aside
          className="flex w-80 shrink-0 flex-col border-l border-border"
          data-testid="right-column"
          aria-label="Активы"
        >
          <div className="min-h-0 flex-1">
            <AssetList activeSymbol={symbol} onSelect={openSymbol} favorites={settings.favorites} onFavoritesChange={setFavorites} badges={badges} />
          </div>
          <RecommendedButton count={activeCount([...impulses, ...hourMoves], breakouts)} pulse={pulse} open={panel === "recommended"} onToggle={toggleRecommended} />
          <TradeTape store={tape} />
        </aside>
      </div>
    </div>
  );
}
