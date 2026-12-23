import { setImmediate } from "node:timers/promises";
import { connection } from "next/server";
import type { BacktestReport, BacktestTrade } from "@/lib/types";
import { backtestRunner } from "@/lib/server/runtime";

/**
 * `BacktestReport` of a run, going or over (PRD §12.5); `?trades=1` adds its `trades`, in the order of their entries:
 * with `event` (may repeat) those of these events only, with `limit` no more than so many. */
export async function GET(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  await connection();
  const { runId } = await params;
  const report = backtestRunner().report(runId);
  if (!report) return Response.json({ error: "no such backtest" }, { status: 404 });
  const headers = { "Cache-Control": "no-store", "Content-Type": "application/json" };
  const query = new URL(request.url).searchParams;
  if (query.get("trades") !== "1") return Response.json(report, { headers });
  const limit = Number(query.get("limit") ?? Infinity);
  if (!(limit > 0)) return Response.json({ error: "limit must be a positive number" }, { status: 400 });
  const pieces = withTrades(report, backtestRunner().trades(runId, query.has("event") ? query.getAll("event") : null), limit);
  const body = new ReadableStream<string>({
    async pull(controller) {
      await setImmediate();
      const { done, value } = pieces.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
  });
  return new Response(body.pipeThrough(new TextEncoderStream()), { headers });
}

/** The JSON of `{ ...report, trades }` in pieces: 90 000 trades at once would hold the screener, on the same thread, for 0.2 s. */
function* withTrades(report: BacktestReport, chunks: Iterable<BacktestTrade[]>, limit: number): Generator<string, void> {
  yield `${JSON.stringify(report).slice(0, -1)},"trades":[`;
  let comma = "";
  let left = limit;
  for (const trades of chunks) {
    yield comma + JSON.stringify(trades.slice(0, left)).slice(1, -1);
    comma = ",";
    left -= trades.length;
    if (left <= 0) break;
  }
  yield "]}";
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
