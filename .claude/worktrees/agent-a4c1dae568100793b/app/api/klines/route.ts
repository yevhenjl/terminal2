import { klinesQuery, klinesWeight, parseKlineRows } from "@/lib/exchange/binance/klines";
import { fetchBinance, klinesWeightHeaders } from "@/lib/exchange/binance/rest";

// Proxy of GET /fapi/v1/klines with validation on both sides (PRD §2, §3)
export async function GET(request: Request) {
  const query = klinesQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) {
    return Response.json({ error: "invalid query", issues: query.error.issues }, { status: 400 });
  }
  const { symbol, tf, limit, endTime } = query.data;

  const result = await fetchBinance("/fapi/v1/klines", {
    symbol, interval: tf, limit: String(limit),
    ...(endTime !== undefined && { endTime: String(endTime) }),
  }, { weight: klinesWeight(limit) });
  if (!result.ok) return result.error;

  try {
    const candles = parseKlineRows(await result.response.json(), result.fetchedAt);
    return Response.json({ candles }, { headers: klinesWeightHeaders(limit) });
  } catch {
    return Response.json({ error: "unexpected klines format from Binance" }, { status: 502 });
  }
}
