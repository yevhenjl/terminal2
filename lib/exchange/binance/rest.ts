import { fixtureRest, fixturesEnabled } from "@/lib/fixtures/server";
import { BINANCE_REST } from "./endpoints";
import { klinesWeight } from "./klines";
import { RestBannedError, restLimiter, type RestLimiter } from "./rate-limiter";

/**
 * `fetchedAt` is the "now" of the answer: the receive time, or the recording's time in FIXTURES mode. `sentAt`
 * is when the request left, after any wait in the limiter's queue (the clock sync needs the bare round trip).
 */
export type BinanceResult = { ok: true; response: Response; fetchedAt: number; sentAt: number } | { ok: false; error: Response };

export interface FetchBinanceOptions {
  /** Request weight on Binance's scale (default 1); `/futures/data/*` always weighs 0. */
  weight?: number;
  /** For tests; defaults to the process-wide limiter. */
  limiter?: RestLimiter;
}

const rateLimited = (status: 429 | 418, retryAfterSec: number): Response =>
  Response.json(
    { error: status === 418 ? "IP banned by Binance" : "rate limited by Binance" },
    { status, headers: { "Retry-After": String(retryAfterSec) } },
  );

/**
 * One GET to Binance REST for our route handlers (PRD §2, §15): goes through the rate limiter
 * (weight bucket, `/futures/data/*` counter, used-weight tracking), keeps 429 (pause) and 418
 * (IP ban, REST stopped) apart, and turns network and other upstream failures into ready-made
 * error responses. While the limiter is paused or banned the handler answers at once with
 * `Retry-After` instead of hanging; background workers call `restLimiter.acquire` and wait.
 */
export async function fetchBinance(
  path: string,
  params: Record<string, string>,
  { weight = 1, limiter = restLimiter }: FetchBinanceOptions = {},
): Promise<BinanceResult> {
  if (fixturesEnabled()) return fetchFromFixtures(path, params);
  const stopped = limiter.state();
  if (stopped.status !== "ok") {
    return { ok: false, error: rateLimited(stopped.status === "banned" ? 418 : 429, stopped.retryAfterSec) };
  }

  const futuresData = path.startsWith("/futures/data/");
  try {
    await limiter.acquire(futuresData ? 0 : weight, futuresData ? "futuresData" : "weighted");
  } catch (error) {
    if (error instanceof RestBannedError) return { ok: false, error: rateLimited(418, error.retryAfterSec) };
    throw error;
  }

  const url = new URL(path, BINANCE_REST);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  let upstream: Response;
  const sentAt = Date.now();
  try {
    upstream = await fetch(url, { cache: "no-store" });
  } catch {
    return { ok: false, error: Response.json({ error: "Binance is unreachable" }, { status: 502 }) };
  }
  limiter.recordResponse(upstream.headers);

  if (upstream.status === 429 || upstream.status === 418) {
    const retryAfter = Number(upstream.headers.get("retry-after"));
    limiter.onRateLimited(upstream.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null);
    return { ok: false, error: rateLimited(upstream.status, limiter.state().retryAfterSec) };
  }
  if (!upstream.ok) {
    // Binance's own error code (`{ code: -1130, msg }`) rides along so a handler can tell an expected refusal from a fault
    const code = await upstream.json().then((b: { code?: unknown }) => (typeof b?.code === "number" ? b.code : undefined), () => undefined);
    return {
      ok: false,
      error: Response.json(
        { error: "Binance rejected the request", status: upstream.status, ...(code !== undefined && { code }) },
        { status: 502 },
      ),
    };
  }
  return { ok: true, response: upstream, fetchedAt: Date.now(), sentAt };
}

/** FIXTURES=1: the request is answered from the recording; the network is never touched. */
function fetchFromFixtures(path: string, params: Record<string, string>): BinanceResult {
  const hit = fixtureRest(path, params);
  if (!hit) {
    return {
      ok: false,
      error: Response.json({ error: "request not found in the fixture recording", path, params }, { status: 502 }),
    };
  }
  if (hit.status !== 200) return { ok: false, error: Response.json(hit.body, { status: hit.status }) };
  return { ok: true, response: Response.json(hit.body), fetchedAt: hit.at, sentAt: hit.at };
}

/** Weight headers for a klines response: what this request costs and what Binance last reported used. */
export function klinesWeightHeaders(limit: number): Record<string, string> {
  return {
    "X-Request-Weight": String(klinesWeight(limit)),
    "X-Used-Weight-1m": String(restLimiter.state().usedWeight1m),
  };
}
