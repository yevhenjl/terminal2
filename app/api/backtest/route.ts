import { connection } from "next/server";
import { backtestRequest } from "@/lib/backtest/params";
import { BusyError } from "@/lib/backtest/runner";
import { backtestRunner } from "@/lib/server/runtime";
import { settingsStore } from "@/lib/server/settings-store";
import { isStopping } from "@/lib/server/shutdown";

/** The latest runs, newest first, the one that is going with its progress: `{ runs }` (PRD §12.5). */
export async function GET() {
  await connection();
  return Response.json({ runs: backtestRunner().list() }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * Starts a backtest (PRD §12.5) → 202 `{ runId }`. The fee, the Impulse mode and what SR and E are made of are the trader's settings
 * unless the body names them. 409 with the `runId` of the one that is running: there is one at a time.
 */
export async function POST(request: Request) {
  await connection();
  const sent: unknown = await request.json().catch(() => undefined);
  const { takerFeeBps, impulseMode, srWeights, srThresholds, directionMode, reversalWeights } = settingsStore().get();
  const own = {
    feeBps: takerFeeBps, impulseMode, rating: { weights: srWeights, thresholds: srThresholds, directionMode },
    ...(reversalWeights && { reversalWeights: reversalWeights.weights }),
  };
  const body = backtestRequest.safeParse(isObject(sent) ? { ...own, ...sent } : sent);
  if (!body.success) return Response.json({ error: "invalid backtest", issues: body.error.issues }, { status: 400 });
  if (isStopping()) return Response.json({ error: "the server is stopping" }, { status: 503 });
  try {
    return Response.json({ runId: backtestRunner().start(body.data) }, { status: 202 });
  } catch (error) {
    if (error instanceof BusyError) return Response.json({ error: error.message, runId: error.runId }, { status: 409 });
    if (error instanceof RangeError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
