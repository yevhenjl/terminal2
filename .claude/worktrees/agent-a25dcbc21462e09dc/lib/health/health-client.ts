import { z } from "zod";

const restState = z.object({
  status: z.enum(["ok", "paused", "banned"]),
  retryAfterSec: z.number(),
  resumeAt: z.number().nullable(),
});
const healthResponse = z.object({
  rest: restState,
  clock: z.object({ offsetMs: z.number().nullable(), warning: z.boolean() }),
  warnings: z.array(z.string()),
});

export type HealthSummary = z.infer<typeof healthResponse>;

/** The slice of `/api/health` the UI needs: REST ban state (red banner) and the server clock warning. */
export async function fetchHealth(signal?: AbortSignal): Promise<HealthSummary> {
  const res = await fetch("/api/health", { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`health request failed: ${res.status}`);
  return healthResponse.parse(await res.json());
}

const timeResponse = z.object({ exchangeTime: z.number() });

/** Exchange time as the server knows it; the browser measures its own offset against it. */
export async function fetchExchangeTime(): Promise<number> {
  const res = await fetch("/api/time", { cache: "no-store" });
  if (!res.ok) throw new Error(`time request failed: ${res.status}`);
  return timeResponse.parse(await res.json()).exchangeTime;
}
