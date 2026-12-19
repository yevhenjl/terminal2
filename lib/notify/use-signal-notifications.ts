"use client";

import { useEffect, useRef, useState } from "react";
import { useServerStream } from "@/lib/stream/use-server-stream";
import type { Settings, Signal } from "@/lib/types";
import { browserEnv, SignalNotifier } from "./notifier";
import { SoundPlayer } from "./sounds";

/**
 * Sound and browser notification for every new Signal on the page's stream (PRD §13.1, ticket 14).
 * The sound is unlocked by the first click or key press anywhere on the page. Returns the player, so the
 * gear panel can play a sample.
 */
export function useSignalNotifications(settings: Settings, onOpen: (signal: Signal) => void): SoundPlayer {
  const { signals } = useServerStream();
  const [player] = useState(() => new SoundPlayer());
  const latest = useRef({ settings, onOpen });
  useEffect(() => { latest.current = { settings, onOpen }; }, [settings, onOpen]);

  useEffect(() => {
    const unlock = () => {
      player.unlock();
      if (!player.unlocked) return; // no Web Audio in this browser: keep listening costs nothing
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
    };
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
    return () => {
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
    };
  }, [player]);

  useEffect(() => {
    const notifier = new SignalNotifier(
      browserEnv(),
      player,
      () => ({ notify: latest.current.settings.notify, favorites: latest.current.settings.favorites }),
      (signal) => latest.current.onOpen(signal),
    );
    return signals.onSignal((signal) => notifier.handle(signal));
  }, [signals, player]);

  return player;
}
