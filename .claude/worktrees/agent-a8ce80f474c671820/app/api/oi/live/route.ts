import { oiLiveQuery, parseOpenInterest } from "@/lib/exchange/binance/open-interest";
import { fetchBinance } from "@/lib/exchange/binance/rest";

// Proxy of GET /fapi/v1/openInterest (PRD §8): the live point of the OI pane, polled every 10 s
export async function GET(request: Request) {
  const query = oiLiveQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) {
    return Response.json({ error: "symbol must be upper-case, e.g. BTCUSDT" }, { status: 400 });
  }
  const result = await fetchBinance("/fapi/v1/openInterest", { symbol: query.data.symbol });
  if (!result.ok) return result.error;
  try {
    return Response.json(parseOpenInterest(await result.response.json()));
  } catch {
    return Response.json({ error: "unexpected openInterest format from Binance" }, { status: 502 });
  }
}
