import type { TF } from "@/lib/types";

const TF_MS: Record<TF, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000 };

export const tfMs = (tf: TF): number => TF_MS[tf];

/**
 * Milliseconds until the forming candle closes (PRD §5). `offsetMs` is the exchange clock minus ours
 * (PRD §2). Clamped at 0: between the close and the first event of the next candle the line reads 00:00.
 */
export function candleCloseCountdownMs(nowMs: number, openTime: number, tf: TF, offsetMs = 0): number {
  return Math.max(0, openTime + tfMs(tf) - (nowMs + offsetMs));
}

const pad = (n: number) => String(n).padStart(2, "0");
/** Whole seconds left; a started second counts as a whole one. */
const secondsLeft = (ms: number) => Math.ceil(Math.max(0, ms) / 1000);

/** `mm:ss`, `h:mm:ss` while more than an hour is left (4h candles); a started second counts as a whole one, so 00:00 appears only at the close. */
export function formatCandleCountdown(ms: number): string {
  const total = secondsLeft(ms);
  if (total > 3600) return `${Math.floor(total / 3600)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/** `hh:mm:ss` until the next funding charge. */
export function formatFundingCountdown(ms: number): string {
  const total = secondsLeft(ms);
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}
