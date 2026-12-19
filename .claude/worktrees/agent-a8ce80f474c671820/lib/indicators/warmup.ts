/** Candles an indicator of period `n` needs before its value is shown (PRD §5: 3·N). */
export const warmupBars = (n: number): number => 3 * n;

/** True once `candleCount` candles (the current one included) cover the warm-up of period `n`. */
export const isWarmedUp = (candleCount: number, n: number): boolean => candleCount >= warmupBars(n);

/**
 * Blanks the values an indicator of period `n` must not show yet: value `i` (0-based) is based on
 * `i + 1` candles. The indicator itself is computed over the whole series; only its display is cut.
 */
export function applyWarmup<T>(values: readonly T[], n: number): (T | null)[] {
  return values.map((v, i) => (isWarmedUp(i + 1, n) ? v : null));
}
