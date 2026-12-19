import { z } from "zod";
import type { Settings } from "@/lib/types";
import { settingsSchema } from "./schema";

const settingsResponse = z.object(settingsSchema);

/** The whole `Settings` object from the server. */
export async function fetchSettings(signal?: AbortSignal): Promise<Settings> {
  const res = await fetch("/api/settings", { signal });
  if (!res.ok) throw new Error(`settings request failed: ${res.status}`);
  return settingsResponse.parse(await res.json());
}

/** Stores the given keys; rejects with the server's reason when it refuses them. */
export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  const res = await fetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (res.ok) return;
  const body = (await res.json().catch(() => null)) as { error?: string; issues?: string[] } | null;
  throw new Error(body?.issues?.join("; ") ?? body?.error ?? `settings save failed: ${res.status}`);
}
