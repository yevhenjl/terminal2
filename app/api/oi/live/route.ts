import { oiLiveQuery, oiSourceQuery, parseOpenInterest } from "@/lib/exchange/binance/open-interest";
import { fetchBinance } from "@/lib/exchange/binance/rest";
import { bybitOi } from "@/lib/server/runtime";

const MAPPING_WAIT_MS = 2000;

// Proxy of GET /fapi/v1/openInterest (PRD §8): the live point of the OI pane, polled every 10 s. With
// `source=sum` Bybit's current OI from the server's `tickers` stream is added (in Binance's coin units), and
// `bybit` tells whether it was: `ok`, `absent` (no Bybit contract) or `unavailable` (Binance alone in `oi`).
export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const source = oiSourceQuery.safeParse(params.source);
  const query = oiLiveQuery.safeParse(params);
  if (!query.success || !source.success) {
    return Response.json({ error: "symbol must be upper-case, e.g. BTCUSDT; source binance or sum" }, { status: 400 });
  }
  const result = await fetchBinance("/fapi/v1/openInterest", { symbol: query.data.symbol });
  if (!result.ok) return result.error;
  let binance: { oi: number; time: number };
  try {
    binance = parseOpenInterest(await result.response.json());
  } catch {
    return Response.json({ error: "unexpected openInterest format from Binance" }, { status: 502 });
  }
  if (source.data !== "sum") return Response.json(binance);

  const service = bybitOi();
  service.start(); // idempotent; normally running since instrumentation
  // The first request may come before the mapping is loaded; never hold the live point long for it
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([service.mappingFor(query.data.symbol), new Promise<void>((resolve) => { timer = setTimeout(() => resolve(), MAPPING_WAIT_MS); })]);
  clearTimeout(timer);
  const bybit = service.live(query.data.symbol);
  return Response.json({ ...binance, oi: binance.oi + (bybit.state === "ok" ? bybit.oi : 0), bybit: bybit.state });
}
