import type { BacktestMetrics, BacktestTrade } from "@/lib/types";
import { breakEven, type Barriers } from "./barriers";

type Trade = Omit<BacktestTrade, "runId">;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** One order for the same trades, whatever order the symbols came in: by entry, symbol, event, signal, side. */
export const byEntry = (a: Trade, b: Trade): number =>
  a.entryTs - b.entryTs || byText(a.symbol, b.symbol) || byText(a.event, b.event) || a.signalTs - b.signalTs || byText(a.side, b.side);

/** Metrics of PRD §12.4 per event type, after costs, in the order of the event names. */
export function metricsByEvent(trades: readonly Trade[], params: Barriers): Record<string, BacktestMetrics> {
  const byEvent = new Map<string, Trade[]>();
  for (const trade of trades) {
    const list = byEvent.get(trade.event);
    if (list) list.push(trade);
    else byEvent.set(trade.event, [trade]);
  }
  return Object.fromEntries([...byEvent].sort(([a], [b]) => byText(a, b)).map(([event, list]) => [event, metricsOf(list, params)]));
}

/**
 * Metrics of at least one trade. `hitRate` is the share of takes, to be read next to `breakEvenHitRate`. A win in
 * `expectancy` = p·avgWin − (1 − p)·avgLoss and in the profit factor is a trade with r > 0, the ones that ran out of time
 * included, so that no trade is left out; the expectancy then is the average r. The drawdown is that of the R curve in the
 * order the trades closed.
 */
export function metricsOf(trades: readonly Trade[], params: Barriers): BacktestMetrics {
  const n = trades.length;
  let takes = 0, needed = 0, won = 0, lost = 0, minutes = 0;
  for (const trade of trades) {
    if (trade.outcome === 1) takes++;
    if (trade.r > 0) won += trade.r;
    else lost -= trade.r;
    needed += breakEven(trade, params);
    minutes += (trade.exitTs - trade.entryTs) / 60_000;
  }
  let curve = 0, peak = 0, maxDdR = 0;
  for (const { r } of [...trades].sort((a, b) => a.exitTs - b.exitTs || byEntry(a, b))) {
    curve += r;
    peak = Math.max(peak, curve);
    maxDdR = Math.max(maxDdR, peak - curve);
  }
  const avgR = (won - lost) / n;
  return {
    n, hitRate: takes / n, breakEvenHitRate: needed / n, avgR, expectancy: avgR,
    profitFactor: lost > 0 ? won / lost : null, maxDdR, avgMinutes: minutes / n,
  };
}
