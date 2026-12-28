import type { PumpList } from "@/lib/pumps/events";
import type { PumpHabit, WakingLookups } from "./waking";

/** What the list of «Пампы» says of a coin: null for one that is not on it, undefined while it may still come to it. */
export function pumpHabits(listed: () => Pick<PumpList, "rows" | "loaded" | "total" | "leftOut">): WakingLookups["pumps"] {
  let made: ReturnType<typeof listed> | null = null;
  let coins = new Map<string, PumpHabit>();
  return (symbol) => {
    const list = listed(); // a new one once an hour, and while the first year loads
    if (list !== made) coins = new Map(list.rows.map(({ symbol, pumps, strong }) => [symbol, { pumps, strong }]));
    made = list;
    const whole = list.rows.length > 0 && list.loaded === list.total && list.leftOut === 0;
    return coins.get(symbol) ?? (whole ? null : undefined);
  };
}
