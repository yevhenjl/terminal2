// Runs once when the Next.js server starts (PRD §3): the exchange clock offset (PRD §2) and the
// screener engine. `register()` also runs for the Edge runtime and again in dev, so everything is
// guarded by the runtime check and the engine is a singleton on `globalThis`.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { serverClock, startScreener } = await import("@/lib/server/runtime");
  serverClock();
  startScreener(); // returns at once: it loads exchangeInfo and connects in the background
}
