import { connection } from "next/server";
import { calibrationPatch } from "@/lib/backtest/apply-calibration";
import { backtestRunner } from "@/lib/server/runtime";
import { settingsStore } from "@/lib/server/settings-store";

/**
 * The trader confirmed the weights that a run proposes: they and the Direction Mode go into the settings (PRD §12.4) → the
 * new `Settings`. 409 with the reason when the calibration did not hold out of sample. Nothing else writes them.
 */
export async function POST(_: Request, { params }: { params: Promise<{ runId: string }> }) {
  await connection();
  const { runId } = await params;
  const report = backtestRunner().report(runId);
  if (!report) return Response.json({ error: "no such backtest" }, { status: 404 });
  const store = settingsStore();
  const result = calibrationPatch(report, store.get());
  if ("refused" in result) return Response.json({ error: result.refused }, { status: 409 });
  return Response.json(store.update(result.patch), { headers: { "Cache-Control": "no-store" } });
}
