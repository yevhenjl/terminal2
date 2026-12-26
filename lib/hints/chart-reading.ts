import { tfMs } from "@/lib/chart/countdown";
import type { SessionVwap } from "@/lib/chart/vwap-model";
import type { SlopingLine } from "@/lib/levels/sloping";
import type { StructureModel } from "@/lib/levels/structure";
import type { ShownZone } from "@/lib/levels/zones";
import type { Candle, HtfTF, TF } from "@/lib/types";

/** What the chart rules (H08, H12, H15, H17, H21, H22, H26, H30–H32) read of the chart: its candles and the lines it draws now. */
export interface ChartReading {
  symbol: string;
  tf: TF;
  /** Ascending, never empty; the last one may still be forming. */
  candles: readonly Candle[];
  /** Prices of the Fib levels 1.414 and 1.618; null while the grid is hidden. */
  fibZone: readonly [number, number] | null;
  /** Higher-timeframe levels: High / Low of the previous period and the drawn HTF Zones; null while they are off. */
  levels: { htf: HtfTF; ph: number | null; pl: number | null; zones: readonly ShownZone[] } | null;
  /** The session VWAP now; null while it is off. */
  vwap: SessionVwap | null;
  /** The 4h Sloping Lines drawn now; none while they are off. */
  sloping: readonly SlopingLine[];
  /** The layer «Структура» as it is drawn; null while it is off. */
  structure: Pick<StructureModel, "equals"> | null;
}

/** Reads the chart; null while its candles are loading or being repaired after a lost connection. */
export type ChartReader = () => ChartReading | null;

/**
 * The last `n` closed candles, or with `beforeLast` the `n` before the newest one, closed or not. Null when there are
 * fewer, or when a candle is missing between them and the newest one.
 */
export function closedTail({ candles, tf }: Pick<ChartReading, "candles" | "tf">, n: number, beforeLast = false): Candle[] | null {
  const last = candles.at(-1);
  if (!last) return null;
  const end = last.closed && !beforeLast ? candles.length : candles.length - 1;
  const tail = candles.slice(Math.max(0, end - n), end);
  if (tail.length < n) return null;
  return last.t - tail[0].t === (candles.length - 1 - (end - n)) * tfMs(tf) ? tail : null;
}
