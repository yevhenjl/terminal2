import type { CandlestickData, UTCTimestamp } from "lightweight-charts";
import type { Candle } from "@/lib/types";

/** Candle to a chart bar. The data stays UTC seconds; only the labels are local (PRD §5). */
export const toBar = (c: Candle): CandlestickData<UTCTimestamp> => ({
  time: (c.t / 1000) as UTCTimestamp, open: c.o, high: c.h, low: c.l, close: c.c,
});
