import { DEFAULTS } from "@/config/defaults";
import { tfMs } from "@/lib/chart/countdown";
import { oiHistQuery, oiPeriod, parseOiHistRows } from "@/lib/exchange/binance/open-interest";
import { fetchBinance } from "@/lib/exchange/binance/rest";

const DAY_MS = 86_400_000;
/** Binance's code for "parameter 'endTime' is invalid", which is what an endTime beyond the 30 days gets. */
const BINANCE_INVALID_PARAMETER = -1130;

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
  if (!result.ok) {
    // Binance's cut-off is "now − 30 days" on its own clock, so an endTime that passed ours a moment ago can be
    // refused with 400 / -1130 (recorded: fixtures/binance/oi-limit-BTCUSDT.json); that too is just an empty page
    const body = await result.error.clone().json().catch(() => null);
    if (endTime !== undefined && body?.status === 400 && body?.code === BINANCE_INVALID_PARAMETER) {
      return Response.json({ points: [] });
    }
    return result.error;
  }

  try {
    return Response.json({ points: parseOiHistRows(await result.response.json(), tfMs(tf)) });
  } catch {
    return Response.json({ error: "unexpected openInterestHist format from Binance" }, { status: 502 });
  }
}
