import { DEFAULTS } from "@/config/defaults";

/** True when nothing arrived for more than `ws.staleSec` seconds: the chart then gets the yellow «данные устарели» frame (PRD §15). */
export function isStale(now: number, lastDataAt: number, staleSec: number = DEFAULTS.ws.staleSec): boolean {
  return now - lastDataAt > staleSec * 1000;
}
