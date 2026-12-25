import { DEFAULTS } from "@/config/defaults";
import type { SignalHistories, SignalHistory } from "@/lib/signals/history";
import type { BacktestMetrics, BacktestParams, Settings, SignalKind } from "@/lib/types";

const { kTp, kSl, horizonBars, slippageBps, minEvents } = DEFAULTS.backtest;

/** What the result of a Signal depends on besides the market. */
export type SignalSettings = Pick<Settings, "takerFeeBps" | "impulseMode">;

type Measured = Pick<BacktestMetrics, "n" | "avgR" | "seR">;
/** A finished run and what it says of the Impulses and of the confirmed Breakouts; null when it did not look at them. */
export type SignalRun = { params: BacktestParams; coins: number } & Record<SignalKind, Measured | null>;

/**
 * Whether a run traded the Signal in the one standard way at the trader's costs. A run with other barriers or costs is a look
 * at a variant: the best of many would praise the Signal by chance.
 */
const measures = (kind: SignalKind, params: BacktestParams, now: SignalSettings): boolean =>
  params.kTp === kTp && params.kSl === kSl && params.horizonBars === horizonBars && params.execution === "takerTaker"
  && params.feeBps === now.takerFeeBps && params.slippageBps === slippageBps.defaultBps
  && (kind !== "impulse5m" || params.impulseMode === now.impulseMode);

/**
 * What the Signals gave on history, from the latest run with enough of them, so that a look at one coin does not take the
 * place of a large run; without one from the latest that had any. `runs`: newest first.
 */
export function signalHistories(runs: readonly SignalRun[], now: SignalSettings): SignalHistories {
  const of = (kind: SignalKind): SignalHistory | null => {
    const found = runs.flatMap(({ params, coins, [kind]: measured }) =>
      (measured && measured.n > 0 && measures(kind, params, now)
        ? [{ n: measured.n, avgR: measured.avgR, seR: measured.seR ?? null, coins, from: params.from, to: params.to }] : []));
    return found.find(({ n }) => n >= minEvents) ?? found[0] ?? null;
  };
  return { impulse5m: of("impulse5m"), breakout15m: of("breakout15m") };
}
