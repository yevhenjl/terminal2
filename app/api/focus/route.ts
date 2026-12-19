import { connection } from "next/server";
import { focusBody } from "@/lib/server/focus";
import { focusStore } from "@/lib/server/runtime";

// PRD §3: the browser reports the symbols on its charts on a symbol or layout change, and again every
// `focus.refreshSec`; the server forgets a report after `focus.ttlSec` and evaluates these symbols as Candidates
export async function POST(request: Request) {
  await connection();
  const raw = await request.json().catch(() => undefined);
  const body = focusBody.safeParse(raw);
  if (!body.success) return Response.json({ error: "invalid focus", issues: body.error.issues }, { status: 400 });
  focusStore().report(body.data, Date.now());
  return new Response(null, { status: 204 });
}
