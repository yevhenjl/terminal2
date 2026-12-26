"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { DEFAULTS } from "@/config/defaults";
import type { BookStatus } from "@/lib/book/book-engine";
import type { BookFrame } from "@/lib/book/order-book";
import { bookTickerStreamName, parseBookTicker } from "@/lib/exchange/binance/all-market";
import { hintSound, isWatched } from "@/lib/notify/filter";
import { browserEnv } from "@/lib/notify/notifier";
import type { SoundPlayer } from "@/lib/notify/sounds";
import { useServerStream } from "@/lib/stream/use-server-stream";
import { isStale } from "@/lib/chart/stale";
import type { Settings, TF } from "@/lib/types";
import { readHintsHidden, readHintsRaised, writeHintsHidden, writeHintsRaised } from "@/lib/view-state";
import { browserWsManager } from "@/lib/ws/browser-manager";
import { BookFeed, withoutTrades, type FilledBetween } from "./book-feed";
import { BookWatch } from "./book-watch";
import type { ChartReader } from "./chart-reading";
import { HintCenter, type HintView } from "./center";
import { ClientHintRunner } from "./client-runner";
import { HintOutbox } from "./outbox";
import { hintRuleSettings, hintSounds, isMarketWide, type ClientHintContext } from "./rules";
import { SpreadWatch } from "./spread-watch";

export interface UseHintsOptions {
  symbol: string;
  tf: TF;
  settings: Pick<Settings, "favorites" | "hints" | "notify" | "srThresholds">;
  player: Pick<SoundPlayer, "play">;
  /** Exchange clock minus ours, ms. */
  clockOffsetMs: number;
  /** Local time of the last market data from the exchange. */
  lastDataAt: () => number;
  /** USDT the aggressors filled of a Wall's bin between two moments (exchange time), from the symbol's trades. */
  filledBetween: FilledBetween;
  /** Exchange time of the symbol's next funding charge; null while unknown. */
  nextFundingAt: () => number | null;
  /** The trader clicked the browser notification of another coin's move (H28, H33). */
  onOpen: (symbol: string) => void;
}

export interface UseHints extends HintView {
  dismiss: (id: string) => void;
  /** `H` and the switch in the history panel. */
  toggleHidden: () => void;
  /** A candle of the chart closed: the client rules are evaluated at once. */
  candleClosed: () => void;
  /** Status of the shown order book; a null key while the strip is hidden. */
  bookStatus: (key: string | null, status: BookStatus) => void;
  /** Every frame of the shown order book; null when the strip shows none (hidden, another symbol). */
  bookFrame: (frame: BookFrame | null) => void;
  /** The chart hands over the reader of its candles and lines; null when it is gone. */
  chartReader: (read: ChartReader | null) => void;
  /** The tickSize of the chart's symbol is known. */
  tickSize: (symbol: string, tickSize: string) => void;
  /** Median spread of the chart's symbol, bps; null while unknown, or with H19 off. */
  spreadBps: (symbol: string) => number | null;
}

/**
 * The Hints of the chart (PRD §11): server Hints from `/api/stream`, the browser's own rules, their cards, history,
 * sounds, and the `hints` table for the browser's ones.
 */
export function useHints({ symbol, tf, settings, player, clockOffsetMs, lastDataAt, filledBetween, nextFundingAt, onOpen }: UseHintsOptions): UseHints {
  const { hints: hub, signals } = useServerStream();
  const [center] = useState(() => new HintCenter());
  const [book] = useState(() => new BookWatch());
  const [feed] = useState(() => new BookFeed());
  const [spread] = useState(() => new SpreadWatch());
  const view = useSyncExternalStore(center.subscribe, center.get, center.get);
  const latest = useRef({ symbol, tf, settings, player, clockOffsetMs, lastDataAt, filledBetween, nextFundingAt, onOpen });
  useEffect(() => { latest.current = { symbol, tf, settings, player, clockOffsetMs, lastDataAt, filledBetween, nextFundingAt, onOpen }; });
  const readChart = useRef<ChartReader | null>(null);
  const tickSizes = useRef(new Map<string, number>());

  // before the subscriptions below, so the first Hint already meets the right symbol and settings
  const { favorites, notify: { favoritesOnly } } = settings;
  useEffect(
    () => center.configure(settings.hints, (of) => isWatched(of, { favoritesOnly }, favorites)), [center, settings.hints, favorites, favoritesOnly],
  );
  useEffect(() => center.setSymbol(symbol), [center, symbol]);
  useEffect(() => {
    center.setHidden(readHintsHidden());
    return () => center.dispose();
  }, [center]);

  useEffect(() => {
    const env = browserEnv();
    return center.onNew((hint) => {
      const { settings: { hints, notify, favorites: starred }, player: sounds } = latest.current;
      if (notify.sound && hintSounds(hints, hint)) sounds.play(hintSound(hint.severity), notify.volume);
      // a Hint about the whole market: like a Signal, it calls the trader back to the page
      if (!isMarketWide(hint.ruleId) || !notify.browser || !isWatched(hint.symbol, notify, starred) || env.hasFocus() || env.permission() !== "granted") return;
      env.show(hint.symbol, { body: hint.text, tag: hint.id, onClick: () => latest.current.onOpen(hint.symbol) });
    });
  }, [center]);
  useEffect(() => hub.subscribe({ onHint: (hint) => center.add(hint), onEnded: (id) => center.end(id) }), [hub, center]);
  useEffect(
    () => signals.subscribe(() => center.syncSignals(signals.getImpulses(), signals.getBreakouts(), signals.getReversals())),
    [signals, center],
  );

  // H19 alone reads the real-time quotes, up to hundreds a second: no stream while the rule is off
  const spreadOn = hintRuleSettings(settings.hints, "H19").enabled;
  useEffect(() => {
    if (!spreadOn) return;
    spread.prune(Date.now());
    const ws = browserWsManager();
    const offQuotes = ws.subscribe("public", [bookTickerStreamName(symbol)], (message) => {
      const quote = parseBookTicker(message);
      if (quote?.symbol === symbol) spread.tick(symbol, quote.bid, quote.ask);
    });
    const offStatus = ws.onStatus((route, status) => { if (route === "public" && status !== "open") spread.lost(); });
    return () => {
      offQuotes();
      offStatus();
      spread.lost();
    };
  }, [spread, symbol, spreadOn]);

  const runnerRef = useRef<ClientHintRunner | null>(null);
  useEffect(() => {
    const outbox = new HintOutbox();
    const clientContext = (now: number): ClientHintContext => {
      const { symbol: shown, tf: shownTf, lastDataAt: dataAt, filledBetween: filled } = latest.current;
      const reading = feed.read(shown, now);
      const dataAgeMs = now - dataAt();
      // a price that stopped coming is no longer the price
      const chart = isStale(now, dataAt()) ? null : (readChart.current?.() ?? null);
      return {
        nowMs: now + latest.current.clockOffsetMs,
        chart: chart?.symbol === shown && chart.tf === shownTf ? chart : null,
        nextFundingAt: latest.current.nextFundingAt(),
        dataAgeMs,
        bookLostMs: book.lostMs(now),
        walls: reading?.walls ?? [],
        repeatedWalls: reading?.repeated ?? [],
        // without the trades' socket «no trades» would only mean that none were heard
        pulledWalls: browserWsManager().getStatus("market") === "open" ? withoutTrades(reading?.vanished ?? [], filled) : [],
        imbalance: reading?.imbalance ?? null,
        spread: spread.read(shown, now, tickSizes.current.get(shown) ?? null),
        chopThreshold: latest.current.settings.srThresholds.chopThreshold,
      };
    };
    const runner = new ClientHintRunner({
      chart: () => latest.current,
      context: () => clientContext(Date.now()),
      now: () => Date.now() + latest.current.clockOffsetMs,
      enabled: (id) => hintRuleSettings(latest.current.settings.hints, id).enabled,
      onRaised: (raised) => {
        for (const hint of raised) center.add(hint);
        outbox.add(raised);
      },
      onEnded: (ended) => { for (const hint of ended) center.end(hint.id); },
      memory: { read: readHintsRaised, write: writeHintsRaised },
    });
    runnerRef.current = runner;
    runner.start();
    // H16 must not wait for the next second: 5 s without data plus a whole tick would use up its 6 s (PRD §11.4)
    let stale = false;
    const watch = setInterval(() => {
      const now = isStale(Date.now(), latest.current.lastDataAt());
      if (now && !stale) runner.evaluate();
      stale = now;
    }, DEFAULTS.hints.staleCheckMs);
    return () => {
      clearInterval(watch);
      runner.stop();
      runnerRef.current = null;
    };
  }, [center, book, feed, spread]);

  const dismiss = useCallback((id: string) => center.dismiss(id), [center]);
  const toggleHidden = useCallback(() => {
    const hidden = !center.get().hidden;
    center.setHidden(hidden);
    writeHintsHidden(hidden);
  }, [center]);
  const candleClosed = useCallback(() => runnerRef.current?.evaluate(), []);
  const bookStatus = useCallback((key: string | null, status: BookStatus) => book.update(key, status, Date.now()), [book]);
  const bookFrame = useCallback((frame: BookFrame | null) => feed.update(frame, Date.now()), [feed]);
  const chartReader = useCallback((read: ChartReader | null) => { readChart.current = read; }, []);
  const tickSize = useCallback((of: string, size: string) => { tickSizes.current.set(of, Number(size)); }, []);
  const spreadBps = useCallback((of: string) => spread.typical(of, Date.now()), [spread]);
  return { ...view, dismiss, toggleHidden, candleClosed, bookStatus, bookFrame, chartReader, tickSize, spreadBps };
}
