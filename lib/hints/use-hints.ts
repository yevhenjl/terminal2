"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { BookStatus } from "@/lib/book/book-engine";
import { hintSound } from "@/lib/notify/filter";
import type { SoundPlayer } from "@/lib/notify/sounds";
import { useServerStream } from "@/lib/stream/use-server-stream";
import type { Settings, TF } from "@/lib/types";
import { readHintsHidden, writeHintsHidden } from "@/lib/view-state";
import { BookWatch } from "./book-watch";
import { HintCenter, type HintView } from "./center";
import { ClientHintRunner } from "./client-runner";
import { HintOutbox } from "./outbox";
import { hintRuleSettings } from "./rules";

export interface UseHintsOptions {
  symbol: string;
  tf: TF;
  settings: Pick<Settings, "hints" | "notify">;
  player: Pick<SoundPlayer, "play">;
  /** Exchange clock minus ours, ms. */
  clockOffsetMs: number;
  /** Local time of the chart's last kline event. */
  lastDataAt: { readonly current: number };
}

export interface UseHints extends HintView {
  dismiss: (id: string) => void;
  /** `H` and the switch in the history panel. */
  toggleHidden: () => void;
  /** Evaluates the client rules now: a candle of the chart closed, or its data went stale. */
  evaluate: () => void;
  /** Status of the shown order book; a null key while the strip is hidden. */
  bookStatus: (key: string | null, status: BookStatus) => void;
}

/**
 * The Hints of the chart (PRD §11): server Hints from `/api/stream`, the browser's own rules, their cards, history,
 * sounds, and the `hints` table for the browser's ones.
 */
export function useHints({ symbol, tf, settings, player, clockOffsetMs, lastDataAt }: UseHintsOptions): UseHints {
  const { hints: hub, signals } = useServerStream();
  const [center] = useState(() => new HintCenter());
  const [book] = useState(() => new BookWatch());
  const view = useSyncExternalStore(center.subscribe, center.get, center.get);
  const latest = useRef({ symbol, tf, settings, player, clockOffsetMs });
  useEffect(() => { latest.current = { symbol, tf, settings, player, clockOffsetMs }; });

  // before the subscriptions below, so the first Hint already meets the right symbol and settings
  useEffect(() => center.configure(settings.hints), [center, settings.hints]);
  useEffect(() => center.setSymbol(symbol), [center, symbol]);
  useEffect(() => {
    center.setHidden(readHintsHidden());
    return () => center.dispose();
  }, [center]);

  useEffect(() => center.onNew((hint) => {
    const { settings: { hints, notify }, player: sounds } = latest.current;
    if (notify.sound && hintRuleSettings(hints, hint.ruleId).sound) sounds.play(hintSound(hint.severity), notify.volume);
  }), [center]);
  useEffect(() => hub.subscribe((hint) => center.add(hint)), [hub, center]);
  useEffect(
    () => signals.subscribe(() => center.syncSignals(signals.getImpulses(), signals.getBreakouts())),
    [signals, center],
  );

  const runnerRef = useRef<ClientHintRunner | null>(null);
  useEffect(() => {
    const outbox = new HintOutbox();
    const runner = new ClientHintRunner({
      chart: () => latest.current,
      context: () => ({ dataAgeMs: Date.now() - lastDataAt.current, bookLostMs: book.lostMs(Date.now()) }),
      now: () => Date.now() + latest.current.clockOffsetMs,
      enabled: (id) => hintRuleSettings(latest.current.settings.hints, id).enabled,
      onRaised: (raised) => {
        for (const hint of raised) center.add(hint);
        outbox.add(raised);
      },
      onEnded: (ended) => { for (const hint of ended) center.end(hint.id); },
    });
    runnerRef.current = runner;
    runner.start();
    return () => {
      runner.stop();
      runnerRef.current = null;
    };
  }, [center, book, lastDataAt]);

  const dismiss = useCallback((id: string) => center.dismiss(id), [center]);
  const toggleHidden = useCallback(() => {
    const hidden = !center.get().hidden;
    center.setHidden(hidden);
    writeHintsHidden(hidden);
  }, [center]);
  const evaluate = useCallback(() => runnerRef.current?.evaluate(), []);
  const bookStatus = useCallback((key: string | null, status: BookStatus) => book.update(key, status, Date.now()), [book]);
  return { ...view, dismiss, toggleHidden, evaluate, bookStatus };
}
