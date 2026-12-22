"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DEFAULTS } from "@/config/defaults";
import type { LiveTicker } from "@/lib/chart/live-ticker";
import { alertHint } from "@/lib/hints/derived";
import { alertNotificationText } from "@/lib/notify/filter";
import { browserEnv } from "@/lib/notify/notifier";
import type { SoundPlayer } from "@/lib/notify/sounds";
import { useServerStream } from "@/lib/stream/use-server-stream";
import type { PriceAlert, Settings } from "@/lib/types";
import { AlertRequestError, changeAlert, createAlert, deleteAlert, reportFiring } from "./client";
import type { AlertChange, AlertFiring } from "./events";
import { TickWatch } from "./tick-watch";

const { attempts, retrySec } = DEFAULTS.alerts.report;

export interface UseAlertsOptions {
  symbol: string;
  ticker: Pick<LiveTicker, "snapshot" | "subscribe">;
  notify: Settings["notify"];
  player: Pick<SoundPlayer, "play">;
  /** Exchange clock minus ours, ms. */
  clockOffsetMs: number;
  /** The trader clicked the browser notification. */
  onOpen: (symbol: string) => void;
}

export interface UseAlerts {
  /** Active alerts of the symbol. */
  items: readonly PriceAlert[];
  /** Prices of the symbol that have an alert, or one on its way to the server: a second one would only fire twice. */
  taken: ReadonlySet<number>;
  /** Why the last change was not saved, or null. */
  error: string | null;
  /** One-shot, by tick, a crossing either way; the rest is chosen in the alert's menu. */
  create: (price: number) => void;
  change: (id: string, change: AlertChange) => void;
  remove: (id: string) => void;
}

/**
 * The Price Alerts of the page (PRD §13.4): those of the shown symbol to draw and edit, checked on its trades too, and
 * for a firing of any symbol the sound, the browser notification and the Hint H27.
 */
export function useAlerts({ symbol, ticker, notify, player, clockOffsetMs, onOpen }: UseAlertsOptions): UseAlerts {
  const { alerts: board, hints } = useServerStream();
  const all = useSyncExternalStore(board.subscribe, board.get, board.get);
  const items = useMemo(() => all.filter((a) => a.symbol === symbol), [all, symbol]);
  const [creating, setCreating] = useState<readonly { symbol: string; price: number }[]>([]);
  const taken = useMemo(
    () => new Set([...items, ...creating.filter((c) => c.symbol === symbol)].map((a) => a.price)), [items, creating, symbol],
  );
  const [error, setError] = useState<string | null>(null);
  const latest = useRef({ notify, player, clockOffsetMs, onOpen });
  // one at a time, so that two quick changes of an alert reach the server in their order
  const queue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => { latest.current = { notify, player, clockOffsetMs, onOpen }; });

  useEffect(() => {
    const env = browserEnv();
    return board.onFired((firings) => {
      const { notify: settings, player: sounds } = latest.current;
      hints.push(firings.map(alertHint));
      // not filtered by «только избранное» or SR: the trader asked for this very price
      if (settings.sound) sounds.play("alert", settings.volume);
      if (!settings.browser || env.hasFocus() || env.permission() !== "granted") return;
      for (const firing of firings) {
        const { title, body } = alertNotificationText(firing);
        env.show(title, { body, tag: firing.id, onClick: () => latest.current.onOpen(firing.alert.symbol) });
      }
    });
  }, [board, hints]);

  useEffect(() => {
    const watch = new TickWatch();
    const check = () => {
      const price = ticker.snapshot().lastPrice;
      if (price === null) return;
      const firings = watch.step(board.get().filter((a) => a.symbol === symbol), price, Date.now() + latest.current.clockOffsetMs);
      if (firings.length === 0) return;
      const before = new Map(board.get().map((a) => [a.id, a.firedTs ?? 0]));
      board.firedHere(firings);
      // after the changes made before it: the server must know the level that was crossed
      for (const firing of firings) void queue.current.then(() => report(firing, before.get(firing.alert.id) ?? 0));
    };
    check();
    const offTicker = ticker.subscribe(check);
    const offBoard = board.subscribe(check); // a new alert learns its side now, not at the next trade
    return () => {
      offTicker();
      offBoard();
    };
  }, [ticker, board, symbol]);

  useEffect(() => {
    if (error === null) return;
    const timer = setTimeout(() => setError(null), DEFAULTS.alerts.errorSec * 1000);
    return () => clearTimeout(timer);
  }, [error]);

  const save = useCallback((run: () => Promise<void>, settled: (saved: boolean) => void = () => {}) => {
    queue.current = queue.current.then(run).then(() => settled(true), (reason: unknown) => {
      settled(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    });
  }, []);

  const create = useCallback((price: number) => {
    const seen = ticker.snapshot().lastPrice ?? undefined;
    const entry = { symbol, price };
    setCreating((prev) => [...prev, entry]);
    save(
      async () => board.created(await createAlert({ symbol, price, kind: "cross", trigger: "tick", repeat: false, seen })),
      () => setCreating((prev) => prev.filter((c) => c !== entry)),
    );
  }, [board, save, symbol, ticker]);

  const change = useCallback((id: string, patch: AlertChange) => {
    const seen = ticker.snapshot().lastPrice ?? undefined;
    save(() => changeAlert(id, patch, seen).catch((reason: unknown) => {
      // deleted in another tab, or its row expired: there is nothing to put back
      if (reason instanceof AlertRequestError && reason.status === 404) board.gone(id);
      throw reason;
    }), board.edit(id, patch));
  }, [board, save, ticker]);

  const remove = useCallback((id: string) => save(() => deleteAlert(id), board.edit(id, null)), [board, save]);

  return { items, taken, error, create, change, remove };
}

/** Tells the server, so that the alert is over for the other tabs and after a reload too. */
async function report({ alert, side, price }: AlertFiring, after: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await reportFiring(alert.id, { after, level: alert.price, side, price });
    } catch (error) {
      const refused = error instanceof AlertRequestError && error.status !== null && error.status < 500;
      if (refused || attempt >= attempts) return console.warn("alerts: firing not reported", error);
      await new Promise((resolve) => setTimeout(resolve, retrySec * 1000));
    }
  }
}
