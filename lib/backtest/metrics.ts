import type { BacktestMetrics, BacktestTrade } from "@/lib/types";
import type { Barriers } from "./barriers";
import { byExit, byText } from "./order";
import { costOf } from "./params";

type Trade = Omit<BacktestTrade, "runId">;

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

/** Distances of the stop and the take of a trade, in price. */
export interface Distances {
  risk: number;
  reward: number;
}

/**
 * Metrics of at least one trade; `distances` tells its barriers, k·ATR₅ or those of a Trade Plan. `hitRate` is the share of
 * takes, to be read next to `breakEvenHitRate`. A win in `expectancy` = p·avgWin − (1 − p)·avgLoss and in the profit factor
 * is a trade with r > 0, the ones that ran out of time included, so that no trade is left out; the expectancy then is the
 * average r. The drawdown is that of the R curve in the order the trades closed.
 */
export function metricsOf<T extends Trade>(
  trades: readonly T[], params: Barriers, distances: (trade: T) => Distances = ({ atr }) => ({ risk: params.kSl * atr, reward: params.kTp * atr }),
): BacktestMetrics {
  const n = trades.length;
  let takes = 0, needed = 0, won = 0, lost = 0, minutes = 0, costs = 0;
  const cost = costOf(params);
  for (const trade of trades) {
    if (trade.outcome === 1) takes++;
    if (trade.r > 0) won += trade.r;
    else lost -= trade.r;
    const { risk, reward } = distances(trade);
    // p* (PRD §12.3): the share of takes at which the costs are earned back; ½ + c / 2k·ATR₅ for equal barriers
    needed += (risk + cost * trade.entry) / (risk + reward);
    costs += (cost * trade.entry) / risk;
    minutes += (trade.exitTs - trade.entryTs) / 60_000;
  }
  let curve = 0, peak = 0, maxDdR = 0;
  for (const { r } of [...trades].sort(byExit)) {
    curve += r;
    peak = Math.max(peak, curve);
    maxDdR = Math.max(maxDdR, peak - curve);
  }
  const avgR = (won - lost) / n;
  return {
    n, hitRate: takes / n, breakEvenHitRate: needed / n, avgR, expectancy: avgR, costR: costs / n,
    profitFactor: lost > 0 ? won / lost : null, maxDdR, avgMinutes: minutes / n,
  };
}
