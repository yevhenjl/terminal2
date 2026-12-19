/** Share of the candle that must pass before its volume is projected (PRD §8). */
export const MIN_PROJECTION_FRAC = 0.25;

/**
 * Volume expected at the close of the forming candle (PRD §8):
 * `V_now · T / max(elapsed, 0.25 · T)`. The floor stops a big trade seconds after the open being
 * multiplied by T / elapsed; elapsed is capped at T so a late clock never projects below `V_now`.
 */
export function projectVolume(volumeNow: number, elapsedMs: number, tfMs: number): number {
  const elapsed = Math.min(tfMs, Math.max(elapsedMs, MIN_PROJECTION_FRAC * tfMs));
  return (volumeNow * tfMs) / elapsed;
}

/** The semi-transparent tail is drawn only from 25% of the candle on, and not after the close. */
export const shouldProject = (elapsedMs: number, tfMs: number): boolean =>
  elapsedMs >= MIN_PROJECTION_FRAC * tfMs && elapsedMs < tfMs;
