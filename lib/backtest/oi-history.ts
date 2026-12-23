import { oiPointsChangePct } from "@/lib/indicators/oi";
import type { OIPoint } from "@/lib/types";

const PERIOD_MIN = 5;
const PERIOD_MS = PERIOD_MIN * 60_000;

/** ΔOI from the points that were out by then. The time it is asked for must not go back. */
export class OiHistory {
  private next = 0;

  constructor(private readonly points: readonly OIPoint[]) {}

  /** Change over `minutes` in percent; null when the newest point is older than `maxAgeMin`. */
  changePct(t: number, minutes: number, maxAgeMin: number): number | null {
    while (this.next < this.points.length && this.points[this.next].t + PERIOD_MS <= t) this.next++;
    const known = this.points.slice(Math.max(0, this.next - minutes / PERIOD_MIN - 1), this.next);
    return oiPointsChangePct(known, minutes, { periodMs: PERIOD_MS, nowMs: t, maxAgeMin });
  }
}
