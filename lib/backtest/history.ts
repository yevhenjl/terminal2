import type { Candle, OIPoint } from "@/lib/types";

/** 1m candles by column: they go to the worker as buffers, without a copy. */
export interface Minutes {
  t: Float64Array;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  v: Float64Array;
  qv: Float64Array;
  takerBuyQv: Float64Array;
  trades: Float64Array;
}

const COLUMNS = ["t", "o", "h", "l", "c", "v", "qv", "takerBuyQv", "trades"] as const satisfies readonly (keyof Minutes)[];

export function packMinutes(candles: readonly Candle[]): Minutes {
  const out = Object.fromEntries(COLUMNS.map((key) => [key, new Float64Array(candles.length)])) as unknown as Minutes;
  for (let i = 0; i < candles.length; i++) for (const key of COLUMNS) out[key][i] = candles[i][key];
  return out;
}

/** The closed 1m candle number `i`. */
export const candleAt = (m: Minutes, i: number): Candle => ({
  t: m.t[i], o: m.o[i], h: m.h[i], l: m.l[i], c: m.c[i], v: m.v[i], qv: m.qv[i], takerBuyQv: m.takerBuyQv[i], trades: m.trades[i], closed: true,
});

export const buffersOf = (minutes: Minutes): ArrayBuffer[] => COLUMNS.map((key) => minutes[key].buffer as ArrayBuffer);

/** What the replay of one symbol reads. */
export interface SymbolHistory {
  symbol: string;
  /** Start of what was loaded: a first candle after it is the coin's listing. */
  from: number;
  /** 1m candles, ascending. */
  minutes: Minutes;
  /** Closed daily candles, a year back, for the HTF Zones. */
  daily: Candle[];
  /** Open interest every 5 minutes as `openInterestHist` has it: a point at `t` is the value at `t` + 5 min. */
  oi: OIPoint[];
  /** Accounts long / short of the whole market in the symbol, every 5 minutes: `ratio` is that of the moment `t`. */
  ratios: { t: number; ratio: number }[];
  /** 1h candles from 14 days before the period, for the volume by the time of day. */
  hourly: Candle[];
}
