import type { Page } from "@playwright/test";
import type { EndedPlan, ReversalRow } from "../../lib/reversal/events";
import { candlesAt, MIN, priceAt, PUMP_AT } from "../../lib/reversal/testing/pump-fade";
import { ReversalTracker } from "../../lib/reversal/tracker";
import type { ReversalState, TF } from "../../lib/types";
import { mockBackend, type Backend, type BackendOptions } from "./backend";

export const PUMP = "PUMPUSDT";
const TF_MIN: Record<TF, number> = { "1m": 1, "5m": 5, "15m": 15, "1h": 60, "4h": 240 };
/** The chart shows the fixture as of this minute: half a minute after the Trigger. */
const SHOWN_MIN = 24.5;

/** What the server's state machine says about the pump-and-fade fixture, by state; a new high at 24:30 cancels the plan. */
function serverRows(): Record<ReversalState, ReversalRow> {
  const tracker = new ReversalTracker();
  const out: Partial<Record<ReversalState, ReversalRow>> = {};
  for (let ms = PUMP_AT; ms <= PUMP_AT + SHOWN_MIN * MIN; ms += 1000) {
    const m5 = candlesAt(ms, 5, 130);
    const state = tracker.row(PUMP)?.state;
    const candles1m = state === "exhaustion" || state === "trigger" ? candlesAt(ms, 1, 650) : null;
    tracker.step(PUMP, {
      closed5m: m5.closed, forming5m: m5.forming, price: priceAt(ms), impulse: null, oneMinute: candles1m ? "ok" : "none", candles1m, levels: null,
      liquidations: { long: 0, short: 0 }, cascadeUsdt: 100_000, funding8hPct: null, btcChg15mPct: 0, oiChangeSince: () => null, spreadBps: 2,
      tickSize: "0.01", riskUsdt: 10, takerFeeBps: 5,
    }, true, ms);
    const row = tracker.row(PUMP);
    // the last one of each state: the first second of «Истощение» has no 1m candles yet
    if (row) out[row.state] = row;
  }
  tracker.onPrice(PUMP, 106.2, PUMP_AT + SHOWN_MIN * MIN);
  out.cancelled = tracker.row(PUMP)!;
  return out as Record<ReversalState, ReversalRow>;
}

/** The fixture moved to the present by whole 5m candles. */
function shiftTimes<T>(value: T, by: number): T {
  const times = new Set(["t", "ts", "since", "entryT", "tp1At"]);
  return JSON.parse(JSON.stringify(value), (key, v: unknown) => (times.has(key) && typeof v === "number" ? v + by : v)) as T;
}

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export interface PumpFade {
  backend: Backend;
  rows: Record<ReversalState, ReversalRow>;
  /** What the server says from now on; the page hears it within a second. Null: no Setup any more. */
  say: (row: ReversalRow | null, ended?: EndedPlan) => void;
}

/** The chart of the pump-and-fade fixture (1m and 5m: the time shift does not keep longer candles whole), and a server whose Reversal Setup the test moves from state to state. */
export async function mockPumpFade(page: Page, opts: BackendOptions = {}): Promise<PumpFade> {
  const backend = await mockBackend(page, { ...opts, settings: { lastSymbol: PUMP, fibShow: false, bookShow: false, ...opts.settings } });
  const at = PUMP_AT + SHOWN_MIN * MIN;
  const by = Math.floor((Date.now() - at) / (5 * MIN)) * 5 * MIN;
  const rows = shiftTimes(serverRows(), by);
  await page.route("**/api/klines*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const minutes = TF_MIN[params.get("tf") as TF];
    if (params.get("symbol") !== PUMP || !minutes) return route.fallback();
    const end = params.get("endTime");
    // the candle that `endTime` falls in is the last one, whole when it is over by now
    const until = end ? Math.min(at, (Math.floor((Number(end) - by) / (minutes * MIN)) + 1) * minutes * MIN) : at;
    const { closed, forming } = candlesAt(until, minutes, Math.min(Number(params.get("limit")), 300));
    return route.fulfill({ json: { candles: shiftTimes(forming ? [...closed.slice(1), forming] : closed, by) } });
  });
  // No live point of open interest: it stands on the candle of the page's clock, which is past the fixture's last one. The answer
  // came at any moment and moved the chart by a bar, sometimes between measuring a candle and the click on it
  await page.route("**/api/oi/live*", (route) => route.fulfill({ json: { oi: 22_000, time: Date.now(), bybit: "unavailable" } }));
  const symbols = [PUMP, "BTCUSDT"];
  await page.route("**/api/symbols*", (route) =>
    route.fulfill({ json: { symbols: symbols.map((symbol) => ({ symbol, tickSize: "0.01", pricePrecision: 2 })), tickers: [] } }));
  // the page connects again right after every answer
  let row: ReversalRow | null = null;
  let endedPlans: EndedPlan[] = [];
  const tickers = symbols.map((symbol, i) => ({ symbol, last: 100, change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 / (i + 1) }));
  await page.route("**/api/stream", (route) => {
    const now = Date.now();
    const impulses = [{ id: "i1", symbol: PUMP, side: "long", state: "active", m5Pct: 5.6, r5Pct: 5.1, since: now - 60_000, tailSince: null, oiChg15mPct: null }];
    const body = `retry: 300\n${sse("snapshot", { ts: now, tickers, impulses, reversals: row ? [row] : [], endedPlans })}`;
    return route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  return { backend, rows, say: (next, ended) => { row = next; endedPlans = ended ? [ended] : []; } };
}
