// The chart's first data, asked for while the page's scripts are still loading (PRD §15: first paint ≤ 1.5 s). An inline
// script at the top of the document requests the settings and, as soon as they tell the symbol and the timeframe, the
// chart's candles; the page's own first requests then take those answers over instead of asking again.

import { DEFAULTS } from "@/config/defaults";

export const SETTINGS_URL = "/api/settings";

/** `/api/klines` with its parameters in one order: the script and the page must come to the same address. */
export function klinesUrl(symbol: string, tf: string, limit: number, endTime?: number): string {
  const params = new URLSearchParams({ symbol, tf, limit: String(limit) });
  if (endTime !== undefined) params.set("endTime", String(endTime));
  return `/api/klines?${params}`;
}

// An answer nobody took for this long (a slow start, a tab opened in the background) is out of date
const MAX_AGE_MS = 10_000;

const KEY = "__earlyRequests";
interface EarlyRequest {
  at: number;
  /** The parsed body; rejects when the request failed. */
  json: Promise<unknown>;
}
type WithEarly = typeof globalThis & { [KEY]?: Record<string, EarlyRequest | undefined> };

/**
 * The inline script. Written as text, not as a function turned into text: a bundler may rewrite a function so that it
 * needs helpers which do not exist yet. The settings are handed on only after the candles were asked for, so the page
 * can never be faster than its own early request. Only the plain terminal asks for candles: the backtest page has no chart
 * of them, and a link to a moment opens another coin. The same address as `klinesUrl`, checked by a test. It is an async
 * module script (an ordinary inline one would wait for the stylesheet above it), so the page may in theory be first: then
 * the script does nothing.
 */
export const EARLY_REQUESTS_SCRIPT = `(function(){
if(window.${KEY})return;var early=window.${KEY}={};
function get(url,then){
var json=fetch(url).then(function(r){if(!r.ok)throw new Error(url+" answered "+r.status);return r.json()}).then(then||function(x){return x});
json.catch(function(){});
early[url]={at:Date.now(),json:json}}
get(${JSON.stringify(SETTINGS_URL)},function(s){
if(s&&s.lastSymbol&&s.defaultTf&&location.pathname+location.search==="/")get("/api/klines?"+new URLSearchParams({symbol:s.lastSymbol,tf:s.defaultTf,limit:"${DEFAULTS.chart.historyBars}"}));
return s})
})()`;

/** The early answer for `url`, once; null when there is none, or it is too old. A failed one resolves to null too. */
export function takeEarly(url: string): Promise<unknown> | null {
  const early = ((globalThis as WithEarly)[KEY] ??= {}); // set by the page itself, it tells a late script to stay out
  const request = early[url];
  if (!request) return null;
  delete early[url];
  if (Date.now() - request.at > MAX_AGE_MS) return null;
  return request.json.catch(() => null);
}

/** `GET url` as JSON: the early answer when there is one, else a request of its own, with `failed` as the error text. */
export async function getJson(url: string, failed: string, signal?: AbortSignal): Promise<unknown> {
  const early = takeEarly(url);
  if (early) {
    const body = await early;
    signal?.throwIfAborted();
    if (body !== null) return body;
  }
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${failed}: ${res.status}`);
  return res.json();
}
