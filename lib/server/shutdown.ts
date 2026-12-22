import { consoleLogger } from "@/lib/log";

// `next start` waits for every connection before it exits, and the browser's stay open for 5 s after the last response
// (HTTP keep-alive). By this time the short answers are out, so the process does not wait for the rest
const FORCE_EXIT_MS = 1500;
const EXIT_CODE = { SIGINT: 130, SIGTERM: 143 } as const;

interface State {
  stopping: boolean;
  hooked: boolean;
  closers: Set<() => void>;
}

// Next.js may load this module more than once (instrumentation vs route handlers): keep the state on globalThis
const KEY = Symbol.for("scalp-terminal.shutdown");
const state = (): State =>
  ((globalThis as typeof globalThis & { [KEY]?: State })[KEY] ??= { stopping: false, hooked: false, closers: new Set() });

/** The process got SIGINT or SIGTERM: nothing new may start. */
export const isStopping = (): boolean => state().stopping;

/** Runs `close` when the server is told to stop, at once if it already was; returns the function that forgets it. */
export function onShutdown(close: () => void): () => void {
  const { stopping, closers } = state();
  if (stopping) {
    close();
    return () => {};
  }
  closers.add(close);
  return () => closers.delete(close);
}

/** Closes everything registered. Idempotent. */
export function shutdown(): void {
  const s = state();
  if (s.stopping) return;
  s.stopping = true;
  for (const close of [...s.closers]) {
    try {
      close();
    } catch (error) {
      consoleLogger.warn("shutdown: closing failed", { error: String(error) });
    }
  }
  s.closers.clear();
}

/**
 * Next.js has its own handlers of these signals: they stop accepting requests and exit once the open ones are done. An
 * SSE stream is never done, so an open page used to keep the old process, screener included, alive for ever.
 */
export function closeOnSignals(): void {
  const s = state();
  if (s.hooked) return;
  s.hooked = true;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      shutdown();
      setTimeout(() => process.exit(EXIT_CODE[signal]), FORCE_EXIT_MS).unref();
    });
  }
}
