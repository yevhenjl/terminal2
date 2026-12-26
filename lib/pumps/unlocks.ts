import { DEFAULTS } from "@/config/defaults";
import type { PumpUnlock } from "./events";
import { DAY_MS } from "./series";

const CFG = DEFAULTS.pumps.unlocks;
/** A larger jump is a corrected figure, not an unlock. */
const MAX_JUMP = 3;

/** The circulating supply rose on this UTC day (days since 1970) by `share` and stayed there. */
export interface SupplyJump { day: number; share: number }

function median(xs: readonly number[]): number {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length === 0 ? NaN : s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Jumps of a daily supply, oldest first; `supply[i]` is that of day `firstDay + i`, NaN when unknown. A jump counts once the supply
 * 5–8 days later confirms it, so the newest ones appear a week late. Jumps within `mergeDays` are one unlock.
 */
export function supplyJumps(supply: readonly number[], firstDay: number): SupplyJump[] {
  const out: SupplyJump[] = [];
  for (let i = 1; i < supply.length - 7; i++) {
    const before = median(supply.slice(Math.max(0, i - 3), i));
    const rise = supply[i] / before - 1;
    const kept = median(supply.slice(i + 5, i + 9)) / before - 1;
    if (!(supply[i] / supply[i - 1] - 1 >= CFG.minJump && kept >= CFG.minJump && kept >= 0.8 * rise && rise < MAX_JUMP)) continue;
    const last = out.at(-1);
    if (last && firstDay + i - last.day <= CFG.mergeDays) last.share = Math.max(last.share, kept);
    else out.push({ day: firstDay + i, share: kept });
  }
  return out;
}

/**
 * The next unlock of a coin with a monthly rhythm, when it is at most `showDays` ahead: the last jump and the median gap of a
 * month, less the day by which the supply is late. Null once that day has passed: whether it happened is known only when the supply shows it.
 */
export function nextUnlock(jumps: readonly SupplyJump[], now: number): PumpUnlock | null {
  const [least, most] = CFG.monthDays;
  const gaps = jumps.slice(1).map((j, i) => j.day - jumps[i].day).filter((gap) => gap >= least && gap <= most);
  const last = jumps.at(-1);
  if (!last || gaps.length < CFG.minGaps) return null;
  return upcoming(last.day + Math.floor(median(gaps)) - CFG.lagDays, now, { sharePct: last.share * 100, estimated: true });
}

/** The unlock of `day` (days since 1970) if it is today or at most `showDays` ahead. */
export function upcoming(day: number, now: number, unlock: Omit<PumpUnlock, "ts">): PumpUnlock | null {
  const ahead = day - Math.floor(now / DAY_MS);
  return ahead >= 0 && ahead <= CFG.showDays ? { ts: day * DAY_MS, ...unlock } : null;
}
