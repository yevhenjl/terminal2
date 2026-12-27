"use client";

import { useEffect, useSyncExternalStore } from "react";
import { serverStream } from "./server-stream";

/** Keeps the shared `/api/stream` connection open while the calling component is mounted. */
export function useServerStream() {
  const stream = serverStream();
  useEffect(() => stream.retain(), [stream]);
  return stream;
}

/** The «Рекомендуемые» data: Impulse, hour move and Breakout rows, the Reversal Setups and the plans that just ended, the Universe warm-up and the new-Signal counter. */
export function useSignals() {
  const { signals } = useServerStream();
  const impulses = useSyncExternalStore(signals.subscribe, signals.getImpulses, signals.getImpulses);
  const hourMoves = useSyncExternalStore(signals.subscribe, signals.getHourMoves, signals.getHourMoves);
  const breakouts = useSyncExternalStore(signals.subscribe, signals.getBreakouts, signals.getBreakouts);
  const reversals = useSyncExternalStore(signals.subscribe, signals.getReversals, signals.getReversals);
  const endedPlans = useSyncExternalStore(signals.subscribe, signals.getEndedPlans, signals.getEndedPlans);
  const warmup = useSyncExternalStore(signals.subscribe, signals.getWarmup, signals.getWarmup);
  const pulse = useSyncExternalStore(signals.subscribe, signals.getPulse, signals.getPulse);
  return { impulses, hourMoves, breakouts, reversals, endedPlans, warmup, pulse };
}

/** «Топ для скальпа»: the last Scalp Rating recalculation. */
export function useRating() {
  const { ratings } = useServerStream();
  return useSyncExternalStore(ratings.subscribe, ratings.get, ratings.get);
}

/** «Монеты в игре»: the last list from the server, null before the first one. */
export function useInPlay() {
  const { inPlay } = useServerStream();
  return useSyncExternalStore(inPlay.subscribe, inPlay.get, inPlay.get);
}

/** «Просыпаются»: the last list from the server, null before the first one. */
export function useWaking() {
  const { waking } = useServerStream();
  return useSyncExternalStore(waking.subscribe, waking.get, waking.get);
}
