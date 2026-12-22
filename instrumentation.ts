// Runs once when the Next.js server starts (PRD §3): the exchange clock offset (PRD §2) and the
// screener engine. `register()` also runs for the Edge runtime and again in dev, so everything is
// guarded by the runtime check and the engine is a singleton on `globalThis`. On SIGINT / SIGTERM the page streams and
// the engine stop, so the process can exit.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { serverClock, startScreener } = await import("@/lib/server/runtime");
  const { closeOnSignals } = await import("@/lib/server/shutdown");
  closeOnSignals();
  serverClock();
  startScreener(); // returns at once: it loads exchangeInfo and connects in the background
}
