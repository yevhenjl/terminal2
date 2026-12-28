import type { BookFrame } from "@/lib/book/order-book";
import type { ReversalPlan } from "@/lib/types";
import type { OpenPlansResponse } from "./open-risk";
import type { BookContext, JournalTrade, NewTrade, TradesResponse } from "./trade";

const API = "/api/trades";
const MAX_WALLS = 20;

/** What a record keeps of the order book on the page; null when it is off, not live, or of another coin. */
export function bookContextOf(frame: BookFrame | null, symbol: string, spreadBps: number | null): BookContext | null {
  if (!frame || frame.symbol !== symbol || frame.status !== "live") return null;
  return {
    source: frame.source, spreadBps, imbalance: frame.imbalance.map(({ pct, value }) => ({ pct, value: value === null ? null : Number(value.toFixed(4)) })),
    walls: [...frame.walls].sort((a, b) => a.distPct - b.distPct).slice(0, MAX_WALLS).map(({ side, price, usdt, distPct, ageSec, confirmed, pulls }) =>
      ({ side, price, usdt: Math.round(usdt), distPct: Number(distPct.toFixed(3)), ageSec: Math.round(ageSec), confirmed, pulls })),
  };
}

/** The plan as it is drawn, for `POST /api/trades`. */
export const recordOf = (symbol: string, { side, entry, sl, tp, exit, costs, atr1m, riskUsdt }: ReversalPlan, book: BookContext | null): NewTrade =>
  ({ symbol, side, entry, sl, tp, exit, costs, atr1m: atr1m ?? null, riskUsdt, book });

async function request(query: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${API}${query}`, init).catch((error: unknown) => {
    if (init?.signal?.aborted) throw error;
    throw new Error("сервер недоступен");
  });
  if (res.ok) return res;
  const answer = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new Error(answer?.error ?? `сервер ответил ${res.status}`);
}

export async function recordTrade(trade: NewTrade): Promise<JournalTrade> {
  const res = await request("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(trade) });
  return ((await res.json()) as { trade: JournalTrade }).trade;
}

export const fetchTrades = async (signal?: AbortSignal): Promise<TradesResponse> => (await (await request("", { signal })).json()) as TradesResponse;

/** The open plans alone, and the beta of `symbol`. */
export const fetchOpenPlans = async (symbol: string, signal?: AbortSignal): Promise<OpenPlansResponse> =>
  (await (await request(`?${new URLSearchParams({ open: "1", symbol })}`, { signal })).json()) as OpenPlansResponse;

export async function removeTrade(id: string): Promise<void> {
  await request(`?${new URLSearchParams({ id })}`, { method: "DELETE" });
}
