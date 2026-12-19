import { DEFAULTS } from "@/config/defaults";
import { tfMs } from "@/lib/chart/countdown";
import { oiHistQuery, oiPeriod, parseOiHistRows } from "@/lib/exchange/binance/open-interest";
import { fetchBinance } from "@/lib/exchange/binance/rest";

const DAY_MS = 86_400_000;

// Proxy of GET /futures/data/openInterestHist (PRD §2, §8). `tf` is the chart timeframe; points come back
// aligned to the candle they belong to (`t` = candle open), so the browser never repeats the alignment rule.
export async function GET(request: Request) {
  const query = oiHistQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) {
    return Response.json({ error: "invalid query", issues: query.error.issues }, { status: 400 });
  }
  const { symbol, tf, limit, endTime } = query.data;

  // Binance keeps only ~30 days; older pages are empty by definition, so do not spend a request on them
  if (endTime !== undefined && endTime < Date.now() - DEFAULTS.oi.historyDays * DAY_MS) {
    return Response.json({ points: [] });
  }

  const result = await fetchBinance("/futures/data/openInterestHist", {
    symbol, period: oiPeriod(tf), limit: String(limit),
    ...(endTime !== undefined && { endTime: String(endTime) }),
  });
  if (!result.ok) return result.error;

  try {
    return Response.json({ points: parseOiHistRows(await result.response.json(), tfMs(tf)) });
  } catch {
    return Response.json({ error: "unexpected openInterestHist format from Binance" }, { status: 502 });
  }
}
