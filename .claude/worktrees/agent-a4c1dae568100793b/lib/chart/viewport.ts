import { DEFAULTS } from "@/config/defaults";

/** Default zoom (PRD §5): the last visibleBars candles plus a right offset in bars. */
export function defaultLogicalRange(barCount: number): { from: number; to: number } {
  const { visibleBars, rightOffsetBars } = DEFAULTS.chart;
  return { from: Math.max(0, barCount - visibleBars), to: barCount - 1 + rightOffsetBars };
}
