import type { SeriesMarker, Time } from "lightweight-charts";
import { symbolSchema } from "@/lib/exchange/symbol";
import type { Side } from "@/lib/types";

/** A Signal in the past the chart is opened at (PRD §12.5: a click on a trade of a backtest). */
export interface ChartMoment {
  symbol: string;
  /** UTC ms. */
  t: number;
  side: Side;
}

/** Address of the terminal at that moment. */
export const momentHref = ({ symbol, t, side }: ChartMoment): string => `/?${new URLSearchParams({ symbol, t: String(t), side })}`;

/** The moment in the terminal's address, or null when there is none or it does not read. */
export function momentFromSearch(search: string): ChartMoment | null {
  const params = new URLSearchParams(search);
  const symbol = symbolSchema.safeParse(params.get("symbol"));
  const t = Number(params.get("t"));
  const side = params.get("side");
  if (!symbol.success || !Number.isSafeInteger(t) || t <= 0 || (side !== "long" && side !== "short")) return null;
  return { symbol: symbol.data, t, side };
}

/** The Signal as an arrow on its candle; nothing on another symbol's chart or while the candle is not loaded. */
export function momentMarker(
  moment: ChartMoment | null, symbol: string, candles: readonly { t: number }[], candleMs: number,
): SeriesMarker<Time>[] {
  if (!moment || moment.symbol !== symbol) return [];
  const t = Math.floor(moment.t / candleMs) * candleMs;
  if (candles.length === 0 || t < candles[0].t || !candles.some((c) => c.t === t)) return [];
  const long = moment.side === "long";
  return [{
    id: "moment", time: (t / 1000) as Time, text: long ? "Сигнал: лонг" : "Сигнал: шорт", color: "#f5c518",
    position: long ? "belowBar" : "aboveBar", shape: long ? "arrowUp" : "arrowDown",
  }];
}
