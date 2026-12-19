import { DEFAULTS } from "@/config/defaults";

/** First candle whose centre is on screen: the i₀ of CVD «от первой видимой свечи» (PRD §8); 0 without a range. */
export function firstVisibleIndex(range: { from: number } | null, count: number): number {
  if (!range || count === 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.ceil(range.from)));
}

/** Default zoom (PRD §5): the last visibleBars candles plus a right offset in bars. */
export function defaultLogicalRange(barCount: number): { from: number; to: number } {
  const { visibleBars, rightOffsetBars } = DEFAULTS.chart;
  return { from: Math.max(0, barCount - visibleBars), to: barCount - 1 + rightOffsetBars };
}
