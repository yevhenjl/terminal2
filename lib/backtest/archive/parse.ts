// The CSV files of data.binance.vision (PRD §12.1). Their formats as seen on real files are in the README,
// «История для бэктеста».
import type { Candle } from "@/lib/types";
import { INTERVAL_MS, type ArchiveInterval } from "./files";

/**
 * One 5-minute row of `metrics`. `t` is the END of its period, as in `openInterestHist`: the open interest is that of the
 * moment `t`, the taker ratio is of the 5 minutes before it. So a row may be used from `t` on without looking ahead.
 * A value Binance does not have is null: the files leave it blank, and write 0 for a missing open interest.
 */
export interface ArchiveMetrics {
  t: number;
  /** Open interest in coins and in USDT. */
  oi: number | null;
  oiUsdt: number | null;
  /** Top traders long / short, by accounts and by positions. */
  topAccountsRatio: number | null;
  topPositionsRatio: number | null;
  /** All accounts long / short (`globalLongShortAccountRatio`, H14). */
  longShortRatio: number | null;
  /** Taker buy / sell volume. */
  takerRatio: number | null;
}

/** A parsed row with the line it came from: the cache keeps the lines as they are. */
export interface ArchiveRow<T> {
  row: T;
  line: string;
}

/** How to read one kind of file. */
export interface ArchiveFormat<T extends { t: number }> {
  header: string;
  parse(cells: string[]): T;
}

export function klineFormat(interval: ArchiveInterval): ArchiveFormat<Candle> {
  const step = INTERVAL_MS[interval];
  return {
    header: "open_time,open,high,low,close,volume,close_time,quote_volume,count,taker_buy_volume,taker_buy_quote_volume,ignore",
    parse(cells) {
      const [t, o, h, l, c, v, , qv, trades, , takerBuyQv] = cells.map(number);
      if (t % step !== 0) throw new Error(`open_time ${cells[0]} is not on the ${interval} grid`);
      if (!(l > 0 && l <= Math.min(o, c) && h >= Math.max(o, c))) throw new Error(`impossible prices ${cells.slice(1, 5).join(", ")}`);
      return { t, o, h, l, c, v, qv, takerBuyQv, trades, closed: true };
    },
  };
}

export const METRICS_FORMAT: ArchiveFormat<ArchiveMetrics> = {
  header: "create_time,symbol,sum_open_interest,sum_open_interest_value,count_toptrader_long_short_ratio,"
    + "sum_toptrader_long_short_ratio,count_long_short_ratio,sum_taker_long_short_vol_ratio",
  parse(cells) {
    // blanks are quoted in the files of 2022
    const [oi, oiUsdt, topAccountsRatio, topPositionsRatio, longShortRatio, takerRatio] = cells.slice(2)
      .map((cell) => (cell === "" || cell === '""' ? null : number(cell)));
    return { t: utc(cells[0]), oi: oi || null, oiUsdt: oiUsdt || null, topAccountsRatio, topPositionsRatio, longShortRatio, takerRatio };
  },
};

/**
 * All rows of a file, ascending by time, each once: klines before August 2022 have no header, `metrics` are not in the order of
 * time since spring 2024 and hold every row twice until spring 2021. Throws when the file is not what it should be.
 */
export function parseArchive<T extends { t: number }>(csv: string, format: ArchiveFormat<T>): ArchiveRow<T>[] {
  const columns = format.header.split(",").length;
  const byTime = new Map<number, ArchiveRow<T>>();
  for (const [i, raw] of csv.split("\n").entries()) {
    const line = raw.trimEnd();
    if (line === "") continue;
    if (i === 0 && /^[a-z]/i.test(line)) {
      if (line !== format.header) throw new Error(`unknown columns: ${line}`);
      continue;
    }
    const cells = line.split(",");
    if (cells.length !== columns) throw new Error(`line ${i + 1} has ${cells.length} columns instead of ${columns}`);
    let row: T;
    try {
      row = format.parse(cells);
    } catch (error) {
      throw new Error(`line ${i + 1}: ${error instanceof Error ? error.message : error}`);
    }
    const twin = byTime.get(row.t);
    if (twin && twin.line !== line) throw new Error(`line ${i + 1}: a second, different row of ${new Date(row.t).toISOString()}`);
    byTime.set(row.t, { row, line });
  }
  return [...byTime.values()].sort((a, b) => a.row.t - b.row.t);
}

function number(cell: string): number {
  const value = Number(cell);
  if (cell.trim() === "" || !Number.isFinite(value)) throw new Error(`«${cell}» is not a number`);
  return value;
}

/** `2026-12-21 00:05:00`, which is UTC. */
function utc(cell: string): number {
  const t = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(cell) ? Date.parse(`${cell.replace(" ", "T")}Z`) : NaN;
  if (Number.isNaN(t)) throw new Error(`«${cell}» is not a time`);
  return t;
}
