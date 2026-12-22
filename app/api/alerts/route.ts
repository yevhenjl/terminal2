import { connection } from "next/server";
import { alertPatch, newAlert } from "@/lib/alerts/events";
import { AlertError } from "@/lib/alerts/watcher";
import { alertWatcher } from "@/lib/server/runtime";

// Price Alerts (PRD §13.4). The page reads them from `/api/stream` (`snapshot`, `alerts`) and changes them here

const NO_STORE = { "Cache-Control": "no-store" };

const invalid = (issues: unknown) => Response.json({ error: "invalid alert", issues }, { status: 400 });

function answer(run: () => Response): Response {
  try {
    return run();
  } catch (error) {
    if (error instanceof AlertError) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

/** Every alert, those that are over included. */
export async function GET() {
  await connection();
  return Response.json({ alerts: alertWatcher().all() }, { headers: NO_STORE });
}

export async function POST(request: Request) {
  await connection();
  const body = newAlert.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return invalid(body.error.issues);
  return answer(() => Response.json({ alert: alertWatcher().create(body.data) }, { status: 201 }));
}

export async function PATCH(request: Request) {
  await connection();
  const body = alertPatch.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return invalid(body.error.issues);
  if ("fired" in body.data) {
    const { id, fired } = body.data;
    return answer(() => Response.json({ alert: alertWatcher().report(id, fired) }));
  }
  const { id, seen, ...change } = body.data;
  return answer(() => Response.json({ alert: alertWatcher().change(id, change, seen) }));
}

/** `DELETE /api/alerts?id=`. */
export async function DELETE(request: Request) {
  await connection();
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return Response.json({ error: "id is required" }, { status: 400 });
  return answer(() => {
    alertWatcher().remove(id);
    return new Response(null, { status: 204 });
  });
}
