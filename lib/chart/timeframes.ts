import type { TF } from "@/lib/types";

/** Timeframes in hotkey order (`1`–`5`, PRD §4). */
export const TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h"] as const satisfies readonly TF[];

// Compile error here when TF gains a member that TIMEFRAMES does not list
const _allTimeframesListed: Exclude<TF, (typeof TIMEFRAMES)[number]> extends never ? true : never = true;
void _allTimeframesListed;
