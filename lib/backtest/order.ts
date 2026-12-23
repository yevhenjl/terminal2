import type { BacktestTrade } from "@/lib/types";

type Trade = Omit<BacktestTrade, "runId">;

export const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** One order for the same trades, whatever order the symbols came in: by entry, symbol, event, signal, side. */
export const byEntry = (a: Trade, b: Trade): number =>
  a.entryTs - b.entryTs || byText(a.symbol, b.symbol) || byText(a.event, b.event) || a.signalTs - b.signalTs || byText(a.side, b.side);

/** The order the trades closed in: that of the R curve and its drawdown. */
export const byExit = (a: Trade, b: Trade): number => a.exitTs - b.exitTs || byEntry(a, b);
