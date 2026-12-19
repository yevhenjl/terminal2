import { connection } from "next/server";
import { serverClock } from "@/lib/server/runtime";

// Exchange time as the server knows it, so the browser can measure its own offset (PRD §2)
export async function GET() {
  await connection();
  const clock = serverClock();
  if (clock.state().offsetMs === null) await clock.sync(); // the start-up sync failed or is still running
  // Without a measured offset this would be our own clock, which says nothing about the exchange
  if (clock.state().offsetMs === null) return Response.json({ error: "exchange clock not measured yet" }, { status: 503 });
  return Response.json({ exchangeTime: clock.exchangeNow() }, { headers: { "Cache-Control": "no-store" } });
}
