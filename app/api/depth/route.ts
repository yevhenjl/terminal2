import { DEFAULTS } from "@/config/defaults";
import { fetchBybit } from "@/lib/exchange/bybit/rest";
import { parseBybitSnapshot } from "@/lib/exchange/bybit/orderbook";

const SYMBOL = /^[A-Z0-9]{2,30}$/;

/**
 * Order book snapshot proxy (PRD §2, §6). `exchange=bybit`: `/v5/market/full_orderbook` of the Bybit contract
 * `symbol` (already mapped by `/api/bybit-symbol`), up to 10 000 levels a side, answered as Bybit's own
 * `{ u, seq, ts, b, a }` so the browser can line it up with the `orderbook.full` deltas. The Binance book is
 * ticket 21. Bybit unreachable or refusing → 502, and the strip says «нет данных» (ADR-0001).
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const exchange = params.get("exchange");
  const symbol = params.get("symbol") ?? "";
  if (exchange !== "bybit") return Response.json({ error: "exchange must be bybit" }, { status: 400 });
  if (!SYMBOL.test(symbol)) return Response.json({ error: "symbol is required" }, { status: 400 });
  try {
    // the book re-syncs within 2 s (PRD §6): a slow Bybit must not hold the request for the 10 s background timeout
    const result = await fetchBybit("/v5/market/full_orderbook", { category: "linear", symbol }, DEFAULTS.bybit.requestTimeoutMs);
    return Response.json(parseBybitSnapshot(result), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // unreachable, a non-zero retCode, or an answer of an unexpected shape
    console.warn("depth: Bybit snapshot unavailable", { symbol, error: String(error) });
    return Response.json({ error: "Bybit order book unavailable" }, { status: 502 });
  }
}
