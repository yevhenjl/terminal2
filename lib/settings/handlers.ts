import { SettingsStore, SettingsValidationError } from "./store";

const NO_STORE = { "Cache-Control": "no-store" };

/** `GET /api/settings`: the whole `Settings` object. */
export function getSettings(store: SettingsStore): Response {
  return Response.json(store.get(), { headers: NO_STORE });
}

/** `PUT /api/settings`: a partial `Settings`; each given key replaces the stored one. Answers with the merged result. */
export async function putSettings(store: SettingsStore, request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "body is not valid JSON" }, { status: 400 });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return Response.json({ error: "body must be a JSON object of settings" }, { status: 400 });
  }
  try {
    return Response.json(store.update(body), { headers: NO_STORE });
  } catch (error) {
    if (error instanceof SettingsValidationError) {
      return Response.json({ error: "invalid settings", issues: error.issues }, { status: 400 });
    }
    throw error;
  }
}
