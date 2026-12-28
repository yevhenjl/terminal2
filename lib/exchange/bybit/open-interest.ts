import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { alignOiTimestamp, oiPeriod } from "@/lib/exchange/binance/open-interest";
import type { OIPoint, TF } from "@/lib/types";
import { fetchBybit } from "./rest";
import type { BybitMapping } from "./symbols";

const INTERVAL: Record<TF, string> = { "1m": "5min", "5m": "5min", "15m": "15min", "1h": "1h", "4h": "4h" };

/** Bybit's `intervalTime` for a chart timeframe: the same period as Binance's series (5m on the 1m chart). */
export const bybitInterval = (tf: TF): string => INTERVAL[oiPeriod(tf)];

const decimalString = z.string().transform(Number).pipe(z.number().finite());
const oiPage = z.object({
  list: z.array(z.object({ openInterest: decimalString, timestamp: z.coerce.number().int() })),
  nextPageCursor: z.string().optional().default(""),
});

/** A Bybit OI sample: open interest in Bybit's quantity units at exchange time `ts`. */
export interface BybitOiRow { ts: number; oi: number; }

/** The `result` of `/v5/market/open-interest`: rows (Bybit lists them newest first) and the next-page cursor. */
export function parseBybitOiPage(result: unknown): { rows: BybitOiRow[]; nextPageCursor: string } {
  const page = oiPage.parse(result);
  return { rows: page.list.map((r) => ({ ts: r.timestamp, oi: r.openInterest })), nextPageCursor: page.nextPageCursor };
}

/**
 * Bybit's OI history between two exchange timestamps (both inclusive), paging with the cursor: at most 200
 * rows a request, so a full Binance page of 500 points takes three.
 */
export async function fetchBybitOiHistory(
  bybitSymbol: string, tf: TF, startTime: number, endTime: number,
  fetch: (path: string, params: Record<string, string>) => Promise<unknown> =
    (path, params) => fetchBybit(path, params, DEFAULTS.bybit.requestTimeoutMs),
): Promise<BybitOiRow[]> {
  const rows: BybitOiRow[] = [];
  const maxPages = Math.ceil(DEFAULTS.oi.pageSize / DEFAULTS.bybit.oiPageSize) + 1;
  let cursor = "";
  for (let page = 0; page < maxPages; page++) {
    const result = await fetch("/v5/market/open-interest", {
      category: "linear", symbol: bybitSymbol, intervalTime: bybitInterval(tf),
      startTime: String(startTime), endTime: String(endTime), limit: String(DEFAULTS.bybit.oiPageSize),
      ...(cursor && { cursor }),
    });
    const { rows: got, nextPageCursor } = parseBybitOiPage(result);
    rows.push(...got);
    if (!nextPageCursor || got.length === 0 || Math.min(...got.map((r) => r.ts)) <= startTime) break;
    cursor = nextPageCursor;
  }
  return rows;
}

/**
 * «Сумма Binance + Bybit» (PRD §8): Binance's aligned points plus Bybit's samples of the same period, which
 * follow the same end-of-period rule. Bybit quantities become Binance units by the mapping's multiplier;
 * Bybit's USDT value uses the price implied by Binance's own point (`oiUsdt / oi`), so both halves are
 * valued at one price. A period missing on either exchange is left out (a gap, never half a sum).
 */
export function sumOiPoints(binance: OIPoint[], bybit: BybitOiRow[], mapping: BybitMapping, candleMs: number): OIPoint[] {
  const theirs = new Map<number, number>();
  for (const r of bybit) theirs.set(alignOiTimestamp(r.ts, candleMs), r.oi * mapping.qtyMultiplier);
  const out: OIPoint[] = [];
  for (const p of binance) {
    const extra = theirs.get(p.t);
    if (extra === undefined || p.oi <= 0) continue;
    const price = p.oiUsdt / p.oi;
    out.push({ t: p.t, oi: p.oi + extra, oiUsdt: p.oiUsdt + extra * price });
  }
  return out;
}
