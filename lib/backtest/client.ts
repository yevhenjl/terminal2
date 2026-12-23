import { DEFAULTS } from "@/config/defaults";
import type { BacktestParams, BacktestReport, BacktestRunSummary, BacktestTrade } from "@/lib/types";
import type { BacktestProgress } from "./runner";

/** Body of `POST /api/backtest` as the page sends it. */
export type BacktestStart = Pick<BacktestParams, "symbols" | "from" | "to" | "events" | "kTp" | "kSl" | "horizonBars" | "feeBps" | "makerFeeBps" | "slippageBps" | "execution" | "calibrate">;

const API = "/api/backtest";
const runUrl = (runId: string) => `${API}/${encodeURIComponent(runId)}`;

export const streamUrl = (runId: string) => `${runUrl(runId)}/stream`;

/** The latest runs, newest first. */
export async function fetchRuns(signal?: AbortSignal): Promise<BacktestRunSummary[]> {
  const res = await fetch(API, { signal });
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  return ((await res.json()) as { runs: BacktestRunSummary[] }).runs;
}

/** The report of a run, without its trades; null when the server does not know it. */
export async function fetchReport(runId: string, signal?: AbortSignal): Promise<BacktestReport | null> {
  const res = await fetch(runUrl(runId), { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  return (await res.json()) as BacktestReport;
}

/** The first `shownTrades` trades of these events in the order of their entries. */
export async function fetchTrades(runId: string, events: readonly string[], signal?: AbortSignal): Promise<BacktestTrade[]> {
  const query = new URLSearchParams([["trades", "1"], ["limit", String(DEFAULTS.backtest.shownTrades)], ...events.map((event) => ["event", event])]);
  const res = await fetch(`${runUrl(runId)}?${query}`, { signal });
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  return ((await res.json()) as { trades: BacktestTrade[] }).trades;
}

/** Starts a run; `busy` when another one is going, then `runId` is that one's. Rejects with the server's reason. */
export async function startRun(body: BacktestStart): Promise<{ runId: string; busy: boolean }> {
  const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const answer = (await res.json().catch(() => null)) as { runId?: string; error?: string; issues?: { message: string }[] } | null;
  if (answer?.runId && (res.ok || res.status === 409)) return { runId: answer.runId, busy: res.status === 409 };
  throw new Error(answer?.issues?.map((issue) => issue.message).join("; ") ?? answer?.error ?? `сервер ответил ${res.status}`);
}

/** Puts the weights that a calibration proposes into the settings, those of the rating with the Direction Mode. Rejects with the server's reason. */
export async function applyCalibration(runId: string, of: "rating" | "reversal"): Promise<void> {
  const res = await fetch(`${runUrl(runId)}/calibration`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ of }) });
  if (res.ok) return;
  const answer = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new Error(answer?.error ?? `сервер ответил ${res.status}`);
}

/** Cancels the run that is going; one that has ended meanwhile keeps its result. */
export async function cancelRun(runId: string): Promise<void> {
  const res = await fetch(runUrl(runId), { method: "DELETE" });
  if (!res.ok && res.status !== 409) throw new Error(`сервер ответил ${res.status}`);
}

/**
 * Progress of a run until it ends, from its SSE stream; returns the unsubscribe function. EventSource reconnects by itself,
 * but not after an answer that is no stream (the server restarting): `onLost` then tells the caller to look again.
 */
export function watchRun(runId: string, onProgress: (progress: BacktestProgress) => void, onLost: () => void): () => void {
  const source = new EventSource(streamUrl(runId));
  source.addEventListener("progress", (event) => {
    const progress = JSON.parse((event as MessageEvent<string>).data) as BacktestProgress;
    if (progress.status === "done" || progress.status === "error") source.close(); // or it would connect again
    onProgress(progress);
  });
  source.addEventListener("error", () => { if (source.readyState === EventSource.CLOSED) onLost(); });
  return () => source.close();
}
