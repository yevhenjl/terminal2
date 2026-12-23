// Names and places of the data.binance.vision USDⓈ-M archives (PRD §12.1), on the site and in the local cache.
import { join } from "node:path";
import type { HtfTF, TF } from "@/lib/types";

export const DAY_MS = 86_400_000;

/** Kline intervals the loader takes. There are no daily files of 1w: those candles span several files. */
export type ArchiveInterval = TF | Exclude<HtfTF, "1w">;

export const INTERVAL_MS: Record<ArchiveInterval, number> = {
  "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": DAY_MS,
};

/** One series of files: candles of an interval, or one of the other daily archives. */
export type ArchiveSeries = ArchiveInterval | "metrics" | "bookDepth" | "aggTrades";

const isInterval = (series: ArchiveSeries): series is ArchiveInterval => series in INTERVAL_MS;

/** UTC day of a moment: its 00:00. */
export const dayStart = (t: number): number => Math.floor(t / DAY_MS) * DAY_MS;

/** `YYYY-MM-DD` of a UTC day. */
export const dayName = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** `YYYY-MM` of a UTC day. */
export const monthName = (t: number): string => new Date(t).toISOString().slice(0, 7);

/** The first moment after a `YYYY-MM` month. */
export function monthEnd(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return Date.UTC(y, m, 1);
}

/** The UTC days that `[from, to)` touches. */
export function daysOf(from: number, to: number): number[] {
  const days: number[] = [];
  for (let day = dayStart(from); day < to; day += DAY_MS) days.push(day);
  return days;
}

/** File name without the extension; `period` is `YYYY-MM-DD` or `YYYY-MM`. */
export const archiveName = (symbol: string, series: ArchiveSeries, period: string): string => `${symbol}-${series}-${period}`;

/** Path of a ZIP under the site's root. Symbols may have letters like `龙虾USDT`, so every part is encoded. */
export function archivePath(symbol: string, series: ArchiveSeries, period: string): string {
  const folder = isInterval(series) ? ["klines", symbol, series] : [series, symbol];
  const span = period.length === 7 ? "monthly" : "daily";
  return ["data", "futures", "um", span, ...folder, `${archiveName(symbol, series, period)}.zip`].map(encodeURIComponent).join("/");
}

// `turbopackIgnore`: or the build takes the whole downloaded history for files of the app

/** `data/archive/{symbol}/{interval}/{date}.csv` (PRD §12.1); the metrics are in the folder `metrics`. */
export const cachePath = (root: string, symbol: string, series: ArchiveSeries, date: string): string =>
  join(/* turbopackIgnore: true */ root, symbol, series, `${date}.csv`);

/** The mark that a monthly file was cut into the days of the cache: its SHA-256, next to them. */
export const monthMarkPath = (root: string, symbol: string, series: ArchiveSeries, month: string): string =>
  join(/* turbopackIgnore: true */ root, symbol, series, `${month}.sha256`);
