import { connection } from "next/server";
import { backtestRunner } from "@/lib/server/runtime";
import { createSseResponse, type SseSink } from "@/lib/server/sse";
import type { BacktestProgress } from "@/lib/backtest/runner";

/**
 * Progress of a run as SSE (PRD §12.5): `progress` with `{ runId, status, progress, error? }`, the current state at once.
 * After `done` or `error` the server ends the stream; the page closes its EventSource then, or it would connect again.
 */
export async function GET(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  await connection();
  const { runId } = await params;
  const runner = backtestRunner();
  if (!runner.progress(runId)) return Response.json({ error: "no such backtest" }, { status: 404 });
  const tell = ({ send, end }: SseSink, progress: BacktestProgress) => {
    send("progress", progress);
    if (progress.status === "done" || progress.status === "error") end();
  };
  return createSseResponse(
    request.signal,
    (sink) => runner.onProgress((progress) => {
      if (progress.runId === runId) tell(sink, progress);
    }),
    (sink) => tell(sink, runner.progress(runId)!),
  );
}
