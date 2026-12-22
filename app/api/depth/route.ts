import { DEFAULTS } from "@/config/defaults";
import { fetchBinance } from "@/lib/exchange/binance/rest";
import { parseBinanceSnapshot } from "@/lib/exchange/binance/depth";
import { fetchBybit } from "@/lib/exchange/bybit/rest";
import { parseBybitSnapshot } from "@/lib/exchange/bybit/orderbook";
import { SYMBOL_PATTERN } from "@/lib/exchange/symbol";

const BINANCE_PATH = { depth: "/fapi/v1/depth", rpi: "/fapi/v1/rpiDepth" } as const;

/**
 * Order book snapshot proxy (PRD §2, §6).
 *
 * `exchange=bybit`: `/v5/market/full_orderbook` of the Bybit contract `symbol` (already mapped by
 * `/api/bybit-symbol`), up to 10 000 levels a side, answered as Bybit's own `{ u, seq, ts, b, a }` so the browser can
 * line it up with the `orderbook.full` deltas. Bybit unreachable or refusing → 502, and the strip says «нет данных»
 * (ADR-0001).
 *
 * `exchange=binance` (ticket 21): the 1000-level snapshot, `kind=depth` (default) from `/fapi/v1/depth`, `kind=rpi`
 * from `/fapi/v1/rpiDepth` (the book with the RPI orders); weight 20 each through the REST limiter; answered as
 * `{ lastUpdateId, E, T, bids, asks }`. A limiter pause or ban keeps Binance's own 429 / 418 and `Retry-After`.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const exchange = params.get("exchange");
  const symbol = params.get("symbol") ?? "";
  if (exchange !== "bybit" && exchange !== "binance") return Response.json({ error: "exchange must be bybit or binance" }, { status: 400 });
  if (!SYMBOL_PATTERN.test(symbol)) return Response.json({ error: "symbol is required" }, { status: 400 });
  if (exchange === "binance") {
    const kind = params.get("kind") ?? "depth";
    if (kind !== "depth" && kind !== "rpi") return Response.json({ error: "kind must be depth or rpi" }, { status: 400 });
    const result = await fetchBinance(BINANCE_PATH[kind], { symbol, limit: String(DEFAULTS.book.snapshotLimit.binance) }, {
      weight: DEFAULTS.book.binance.snapshotWeight,
    });
    if (!result.ok) return result.error;
    try {
      const s = parseBinanceSnapshot(await result.response.json());
      return Response.json(s.raw, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      console.warn("depth: unexpected Binance snapshot", { symbol, kind, error: String(error) });
      return Response.json({ error: "unexpected Binance order book format" }, { status: 502 });
    }
  }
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
