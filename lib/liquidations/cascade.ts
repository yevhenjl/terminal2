import { DEFAULTS } from "@/config/defaults";
import { turnoverThreshold } from "@/lib/tape/tape";

/**
 * `liq.cascade` (PRD §8, the one definition for hint H11 and the Reversal Setup): liquidations of one side within
 * `windowSec` (1 minute) are a cascade from max(100 000 USDT; 0.5 × the symbol's average 1m turnover over the last hour).
 * Null while the turnover is unknown: the floor alone would call an ordinary minute of BTC a cascade.
 */
export function cascadeThreshold(qvPerMin: number | null): number | null {
  return qvPerMin === null ? null : turnoverThreshold(DEFAULTS.liq.cascade, qvPerMin);
}
