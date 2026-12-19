import { DEFAULTS } from "@/config/defaults";
import { tfMs } from "@/lib/chart/countdown";
import { oiHistQuery, oiPeriod, oiSourceQuery, parseOiHistRows } from "@/lib/exchange/binance/open-interest";
import { fetchBinance } from "@/lib/exchange/binance/rest";
import { fetchBybitOiHistory, sumOiPoints } from "@/lib/exchange/bybit/open-interest";
import { bybitOi } from "@/lib/server/runtime";
import type { OIPoint, TF } from "@/lib/types";

const DAY_MS = 86_400_000;
/** Binance's code for "parameter 'endTime' is invalid", which is what an endTime beyond the 30 days gets. */
const BINANCE_INVALID_PARAMETER = -1130;

// Proxy of GET /futures/data/openInterestHist (PRD §2, §8). `tf` is the chart timeframe; points come back
// aligned to the candle they belong to (`t` = candle open), so the browser never repeats the alignment rule.
// `source=sum` adds Bybit's OI of the same periods («Сумма Binance + Bybit», ADR-0001) and says in `bybit`
// how that went: `ok`, `absent` (no Bybit contract: Binance only) or `unavailable` (no points, «нет данных»).
export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const source = oiSourceQuery.safeParse(params.source);
  if (!source.success) return Response.json({ error: "source must be binance or sum" }, { status: 400 });
  delete params.source;
  const query = oiHistQuery.safeParse(params);
  if (!query.success) {
    return Response.json({ error: "invalid query", issues: query.error.issues }, { status: 400 });
  }
  const { symbol, tf, limit, endTime } = query.data;

  // Binance keeps only ~30 days; older pages are empty by definition, so do not spend a request on them
  const sum = source.data === "sum";
  const empty = () => Response.json(sum ? { points: [], bybit: "ok" } : { points: [] });
  if (endTime !== undefined && endTime < Date.now() - DEFAULTS.oi.historyDays * DAY_MS) return empty();

  const result = await fetchBinance("/futures/data/openInterestHist", {
    symbol, period: oiPeriod(tf), limit: String(limit),
    ...(endTime !== undefined && { endTime: String(endTime) }),
  });
  if (!result.ok) {
    // Binance's cut-off is "now − 30 days" on its own clock, so an endTime that passed ours a moment ago can be
    // refused with 400 / -1130 (recorded: fixtures/binance/oi-limit-BTCUSDT.json); that too is just an empty page
    const body = await result.error.clone().json().catch(() => null);
    if (endTime !== undefined && body?.status === 400 && body?.code === BINANCE_INVALID_PARAMETER) return empty();
    return result.error;
  }

  let points: OIPoint[];
  try {
    points = parseOiHistRows(await result.response.json(), tfMs(tf));
  } catch {
    return Response.json({ error: "unexpected openInterestHist format from Binance" }, { status: 502 });
  }
  if (!sum) return Response.json({ points });
  return Response.json(await withBybit(symbol, tf, points));
}

/** Binance's page summed with Bybit's history of the same periods (PRD §8 «Сумма»). */
async function withBybit(symbol: string, tf: TF, points: OIPoint[]): Promise<{ points: OIPoint[]; bybit: string }> {
  // Never hold the chart for a blackholed Bybit: no mapping within the wait reads as unavailable
  const mapping = await withTimeout(bybitOi().mappingFor(symbol), DEFAULTS.bybit.requestTimeoutMs);
  if (mapping === undefined) return { points: [], bybit: "unavailable" };
  if (mapping === null) return { points, bybit: "absent" };
  if (points.length === 0) return { points, bybit: "ok" };
  const candleMs = tfMs(tf);
  // a point at candle t was stamped by the exchange at the candle's close, t + candleMs (the alignment rule)
  try {
    const rows = await fetchBybitOiHistory(mapping.bybitSymbol, tf, points[0].t + candleMs, points.at(-1)!.t + candleMs);
    return { points: sumOiPoints(points, rows, mapping, candleMs), bybit: "ok" };
  } catch (error) {
    console.warn("oi: Bybit history unavailable", { symbol, error: String(error) });
    return { points: [], bybit: "unavailable" };
  }
}

/** The promise's value, or undefined once `ms` have passed. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
