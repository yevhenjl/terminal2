import { connection } from "next/server";
import { backtestRunner } from "@/lib/server/runtime";

/** `BacktestReport` of a run, going or over (PRD §12.5); `?trades=1` adds its `trades`, in the order of their entries. */
export async function GET(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  await connection();
  const { runId } = await params;
  const report = backtestRunner().report(runId);
  if (!report) return Response.json({ error: "no such backtest" }, { status: 404 });
  const trades = new URL(request.url).searchParams.get("trades") === "1" ? { trades: backtestRunner().trades(runId) } : {};
  return Response.json({ ...report, ...trades }, { headers: { "Cache-Control": "no-store" } });
}

/** Cancels the run that is going → its last `progress` (PRD §12.5). 409 for one that is over: its result stays. */
export async function DELETE(_: Request, { params }: { params: Promise<{ runId: string }> }) {
  await connection();
  const { runId } = await params;
  const runner = backtestRunner();
  const ended = await runner.cancel(runId);
  if (ended) return Response.json(ended);
  const progress = runner.progress(runId);
  return progress ? Response.json({ error: "the backtest is over", ...progress }, { status: 409 }) : Response.json({ error: "no such backtest" }, { status: 404 });
}
