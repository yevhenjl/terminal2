import type { Recording, RestEntry } from "./recording";

export interface ReplayedRest { status: number; at: number; body: unknown }

/** Series endpoints are matched by what they are about, and cut to the requested `limit` / `endTime`. */
const SERIES: Record<string, { matchOn: string[]; timeOf: (row: unknown) => number }> = {
  "/fapi/v1/klines": { matchOn: ["symbol", "interval"], timeOf: (row) => Number((row as unknown[])[0]) },
  "/futures/data/openInterestHist": {
    matchOn: ["symbol", "period"], timeOf: (row) => Number((row as { timestamp: unknown }).timestamp),
  },
};

function sameParams(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => a[k] === b[k]);
}

/**
 * Answers one REST request from a recording: an exact match on path and params, except the series
 * endpoints (klines, open interest history), which match on symbol and interval or period and are
 * cut to the requested `limit` / `endTime`. Returns null when the request was not recorded.
 */
export function replayRest(
  recording: Recording, path: string, params: Record<string, string>,
): ReplayedRest | null {
  const exact = recording.rest.find((e) => e.path === path && sameParams(e.params, params));
  if (exact) return { status: exact.status, at: exact.at, body: exact.body };
  const series = SERIES[path];
  if (!series) return null;

  const recorded = recording.rest.find(
    (e: RestEntry) => e.path === path && Array.isArray(e.body) && series.matchOn.every((k) => e.params[k] === params[k]),
  );
  if (!recorded) return null;

  let rows = recorded.body as unknown[];
  if (params.endTime !== undefined) rows = rows.filter((r) => series.timeOf(r) <= Number(params.endTime));
  const limit = Number(params.limit);
  if (Number.isInteger(limit) && limit > 0) rows = rows.slice(-limit);
  return { status: recorded.status, at: recorded.at, body: rows };
}
