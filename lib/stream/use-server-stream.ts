"use client";

import { useEffect, useSyncExternalStore } from "react";
import { serverStream } from "./server-stream";

/** Keeps the shared `/api/stream` connection open while the calling component is mounted. */
export function useServerStream() {
  const stream = serverStream();
  useEffect(() => stream.retain(), [stream]);
  return stream;
}

/** The «Рекомендуемые» data: Impulse rows and the new-Signal counter. */
export function useSignals() {
  const { signals } = useServerStream();
  const impulses = useSyncExternalStore(signals.subscribe, signals.getImpulses, signals.getImpulses);
  const pulse = useSyncExternalStore(signals.subscribe, signals.getPulse, signals.getPulse);
  return { impulses, pulse };
}
