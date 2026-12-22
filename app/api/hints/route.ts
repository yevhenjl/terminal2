import { connection } from "next/server";
import { hintsBody } from "@/lib/hints/events";
import { hintJournal } from "@/lib/server/runtime";

// Hints of the browser's own rules (PRD §11.4: every Hint is stored, to check later how often its rule was right). The
// server's Hints are written by the screener; a repeated POST changes nothing
export async function POST(request: Request) {
  await connection();
  const raw = await request.json().catch(() => undefined);
  const body = hintsBody.safeParse(raw);
  if (!body.success) return Response.json({ error: "invalid hints", issues: body.error.issues }, { status: 400 });
  hintJournal().record(body.data.hints);
  return new Response(null, { status: 204 });
}
