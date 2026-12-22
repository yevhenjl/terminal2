import { DEFAULTS } from "@/config/defaults";
import { SYMBOL_PATTERN } from "@/lib/exchange/symbol";
import { fixturesEnabled, recordingWithStream } from "@/lib/fixtures/server";
import { bybitOi } from "@/lib/server/runtime";

/**
 * Where a Binance symbol lives on Bybit (PRD §2 mapping, ticket 11), for the browser's book strip (ticket 20):
 * `{ state: "ok", bybitSymbol, qtyMultiplier }`, `{ state: "absent" }` (no unambiguous Bybit contract: no Bybit
 * book), or HTTP 503 `{ state: "unavailable" }` when the mapping cannot be loaded now (Bybit down, ADR-0001).
 * With FIXTURES=1 a symbol whose `orderbook.full` stream is recorded maps to itself, every other one is absent.
 */
export async function GET(request: Request) {
  const symbol = new URL(request.url).searchParams.get("symbol") ?? "";
  if (!SYMBOL_PATTERN.test(symbol)) return Response.json({ error: "symbol is required" }, { status: 400 });
  if (fixturesEnabled()) {
    let recorded: boolean;
    try {
      recorded = recordingWithStream(`orderbook.full.${symbol}`) !== null;
    } catch (error) {
      return Response.json({ error: `cannot read the recordings: ${String(error)}` }, { status: 500 });
    }
    return Response.json(recorded ? { state: "ok", bybitSymbol: symbol, qtyMultiplier: 1 } : { state: "absent" });
  }
  const mapping = await withTimeout(bybitOi().mappingFor(symbol), DEFAULTS.bybit.requestTimeoutMs);
  if (mapping === undefined) return Response.json({ state: "unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
  if (mapping === null) return Response.json({ state: "absent" });
  return Response.json({ state: "ok", bybitSymbol: mapping.bybitSymbol, qtyMultiplier: mapping.qtyMultiplier });
}

/** The promise's value, or undefined once `ms` have passed: a blackholed Bybit must not hold the page. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
