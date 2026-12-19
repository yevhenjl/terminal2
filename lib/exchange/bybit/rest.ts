import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { fixtureRest, fixturesEnabled } from "@/lib/fixtures/server";

// Server-side Bybit V5 REST base (PRD §2), overridable like BINANCE_REST
export const BYBIT_REST = process.env.BYBIT_REST ?? "https://api.bybit.com";
// Server-side Bybit V5 public linear WebSocket (the route is appended by the protocol)
export const BYBIT_WS = process.env.BYBIT_WS ?? "wss://stream.bybit.com";

/** Why a Bybit request gave nothing usable: the network, HTTP, or Bybit's own `retCode`. */
export class BybitError extends Error {}

const envelope = z.object({ retCode: z.number(), retMsg: z.string().optional(), result: z.unknown() });

/**
 * One GET to Bybit V5 public REST, returning the `result` object. Bybit answers errors with HTTP 200 and a
 * non-zero `retCode`, so both are checked. Its public limit (600 requests per 5 s per IP) is far above what
 * the OI pane and the mapping ask for, so there is no limiter. With FIXTURES=1 the answer comes from the
 * recording and the network is never touched.
 */
export async function fetchBybit(
  path: string, params: Record<string, string>, timeoutMs: number = DEFAULTS.bybit.restTimeoutMs,
): Promise<unknown> {
  let body: unknown;
  if (fixturesEnabled()) {
    const hit = fixtureRest(path, params);
    if (!hit || hit.status !== 200) throw new BybitError(`${path} is not in the fixture recording`);
    body = hit.body;
  } else {
    const url = new URL(path, BYBIT_REST);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    let response: Response;
    try {
      response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new BybitError(`Bybit is unreachable: ${String(error)}`);
    }
    if (!response.ok) throw new BybitError(`${path} answered HTTP ${response.status}`);
    body = await response.json().catch(() => null);
  }
  const parsed = envelope.safeParse(body);
  if (!parsed.success) throw new BybitError(`unexpected ${path} format from Bybit`);
  if (parsed.data.retCode !== 0) throw new BybitError(`${path} answered retCode ${parsed.data.retCode}: ${parsed.data.retMsg ?? ""}`);
  return parsed.data.result;
}
