import type { PriceAlert } from "@/lib/types";
import { alertResponse, type AlertChange, type FiringReport, type NewAlert } from "./events";

/** A request that failed; `status` is null when the server did not answer. */
export class AlertRequestError extends Error {
  constructor(readonly status: number | null, message: string) {
    super(message);
  }
}

async function request(method: "POST" | "PATCH" | "DELETE", body: unknown, query = ""): Promise<Response> {
  const res = await fetch(`/api/alerts${query}`, {
    method, ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => { throw new AlertRequestError(null, "сервер недоступен"); });
  if (res.ok) return res;
  const answer = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new AlertRequestError(res.status, answer?.error ?? `ответ ${res.status}`);
}

export async function createAlert(input: NewAlert): Promise<PriceAlert> {
  return alertResponse.parse(await (await request("POST", input)).json()).alert;
}

export async function changeAlert(id: string, change: AlertChange, seen?: number): Promise<void> {
  await request("PATCH", { id, ...change, seen });
}

export async function reportFiring(id: string, fired: FiringReport): Promise<void> {
  await request("PATCH", { id, fired });
}

/** One that is gone already is fine. */
export async function deleteAlert(id: string): Promise<void> {
  await request("DELETE", undefined, `?${new URLSearchParams({ id })}`).catch((error: unknown) => {
    if (!(error instanceof AlertRequestError) || error.status !== 404) throw error;
  });
}
