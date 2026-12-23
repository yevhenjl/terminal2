import { connection } from "next/server";
import { z } from "zod";
import { calibrationPatch, reversalWeightsPatch } from "@/lib/backtest/apply-calibration";
import { backtestRunner } from "@/lib/server/runtime";
import { settingsStore } from "@/lib/server/settings-store";

/** Which weights: those of the Scalp Rating, or those of the Exhaustion Score E. */
const bodySchema = z.object({ of: z.enum(["rating", "reversal"]) }).strict();

/**
 * The trader confirmed the weights that a run proposes: they go into the settings, those of the rating with the Direction
 * Mode (PRD §12.4) → the new `Settings`. 409 with the reason when the calibration did not hold out of sample. Nothing else writes them.
 */
export async function POST(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  await connection();
  const { runId } = await params;
  const body = bodySchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return Response.json({ error: "invalid calibration", issues: body.error.issues }, { status: 400 });
  const report = backtestRunner().report(runId);
  if (!report) return Response.json({ error: "no such backtest" }, { status: 404 });
  const store = settingsStore();
  const result = (body.data.of === "rating" ? calibrationPatch : reversalWeightsPatch)(report, store.get());
  if ("refused" in result) return Response.json({ error: result.refused }, { status: 409 });
  return Response.json(store.update(result.patch), { headers: { "Cache-Control": "no-store" } });
}
