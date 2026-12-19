import { connection } from "next/server";
import { settingsStore } from "@/lib/server/settings-store";
import { getSettings, putSettings } from "@/lib/settings/handlers";

// PRD §3: settings live in SQLite on the server and are the single source of truth
export async function GET() {
  await connection(); // read per request, never prerendered
  return getSettings(settingsStore());
}

export async function PUT(request: Request) {
  await connection();
  return putSettings(settingsStore(), request);
}
