import { connection } from "next/server";
import { z } from "zod";
import { backtestRunner } from "@/lib/server/runtime";
import { settingsSchema } from "@/lib/settings/schema";

const query = z.object({ feeBps: z.string().min(1).transform(Number).pipe(settingsSchema.takerFeeBps), impulseMode: settingsSchema.impulseMode });

/** What the Impulses and the confirmed Breakouts gave in the backtests, for the trader's fee and kind of Impulse. */
export async function GET(request: Request) {
  await connection();
  const asked = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!asked.success) return Response.json({ error: "feeBps and impulseMode are needed", issues: asked.error.issues }, { status: 400 });
  const { feeBps: takerFeeBps, impulseMode } = asked.data;
  return Response.json(backtestRunner().signalHistories({ takerFeeBps, impulseMode }), { headers: { "Cache-Control": "no-store" } });
}
