import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setImmediate } from "node:timers/promises";
import { DEFAULTS } from "@/config/defaults";
import { symbolSchema } from "@/lib/exchange/symbol";
import { consoleLogger, type Logger } from "@/lib/log";
import type { Candle } from "@/lib/types";
import { ArchiveRejectedError, downloadArchive, type DownloadOptions } from "./download";
import { cachePath, DAY_MS, dayName, daysOf, dayStart, INTERVAL_MS, monthEnd, monthMarkPath, monthName, type ArchiveInterval, type ArchiveSeries } from "./files";
import { klineFormat, METRICS_FORMAT, parseArchive, type ArchiveFormat, type ArchiveMetrics, type ArchiveRow } from "./parse";
import { RestDays } from "./rest-day";

const CFG = DEFAULTS.backtest.archive;

/**
 * A UTC day without all of its data. `absent`: no file (the coin was not listed, or the file is not out yet); `rejected`:
 * the file is there but failed its checksum or its format; `partial`: some rows are missing, the others are in the result.
 * Today is never `partial`. A backtest names these days in its report.
 */
export interface HistoryGap {
  date: string;
  reason: "absent" | "rejected" | "partial";
  detail?: string;
}

export interface History<T> {
  /** Ascending by `t`, `from ≤ t < to`. Holes inside a day are left as they are, nothing is interpolated. */
  rows: T[];
  gaps: HistoryGap[];
}

export interface HistoryRange {
  symbol: string;
  /** UTC ms, half-open `[from, to)`, by the open time: with a `to` off the grid the last candle closes after it. */
  from: number;
  to: number;
  /** Stops the load before its next file. */
  signal?: AbortSignal;
}

export interface ArchiveLoaderOptions extends DownloadOptions {
  cacheDir?: string;
  restDays?: Pick<RestDays, "load">;
  now?: () => number;
  log?: Logger;
}

interface Day<T> {
  day: number;
  rows: T[];
  /** Why there are no rows. */
  gap?: HistoryGap;
}

/** What one load works on: a series of one symbol and how its files read. */
interface Series<T extends { t: number }> {
  symbol: string;
  name: ArchiveSeries;
  format: ArchiveFormat<T>;
  /** Rows of a whole day. */
  perDay: number;
  /** Metrics have daily files only. */
  monthly: boolean;
  /** For a young day without a file. */
  rest?: (day: number) => Promise<T[]>;
}

/**
 * History for the backtest from data.binance.vision (PRD §12.1): downloads a day once, checks its SHA-256 and its format,
 * and keeps it as `data/archive/{symbol}/{interval}/{date}.csv`. The network being down is an error, not a gap: a backtest
 * must not quietly run on less data than it was asked for. A day without a file is asked for again by every load: nothing
 * tells a day before the listing from a file that is late, and Binance has been weeks late.
 *
 * Use it on the main thread: a worker thread has a REST limiter of its own, which knows nothing of the screener's.
 */
export class ArchiveLoader {
  private readonly root: string;
  private readonly restDays: Pick<RestDays, "load">;
  private readonly now: () => number;
  private readonly log: Logger;

  constructor(private readonly opts: ArchiveLoaderOptions = {}) {
    this.root = opts.cacheDir ?? CFG.cacheDir;
    this.restDays = opts.restDays ?? new RestDays();
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? consoleLogger;
  }

  /** Closed candles. The youngest days, today included, come over REST while the archive does not have them. */
  klines({ interval, ...range }: HistoryRange & { interval: ArchiveInterval }): Promise<History<Candle>> {
    return this.load(range, {
      symbol: range.symbol, name: interval, format: klineFormat(interval), perDay: DAY_MS / INTERVAL_MS[interval], monthly: true,
      rest: (day) => this.restDays.load(range.symbol, interval, day),
    });
  }

  /** Open interest, long / short and taker ratios every 5 minutes. Today and a day whose file is not out yet are gaps. */
  metrics(range: HistoryRange): Promise<History<ArchiveMetrics>> {
    return this.load(range, { symbol: range.symbol, name: "metrics", format: METRICS_FORMAT, perDay: 288, monthly: false });
  }

  private async load<T extends { t: number }>({ from, to, signal }: HistoryRange, series: Series<T>): Promise<History<T>> {
    symbolSchema.parse(series.symbol); // it becomes a folder name
    const days = daysOf(from, Math.min(to, this.now()));
    if (series.monthly) await this.cacheMonths(series, days, signal);
    const loaded = await mapLimit(days, CFG.concurrency, (day) => this.day(series, day, signal));
    await this.fillOverRest(series, loaded, signal);
    const today = dayStart(this.now());
    const history: History<T> = { rows: [], gaps: [] };
    for (const { day, rows, gap } of loaded) {
      if (gap) history.gaps.push(gap);
      else if (rows.length < series.perDay && day < today) {
        history.gaps.push({ date: dayName(day), reason: "partial", detail: `${rows.length} of ${series.perDay} rows` });
      }
      for (const row of rows) if (row.t >= from && row.t < to) history.rows.push(row);
    }
    return history;
  }

  /** One day from the cache or the archive. */
  private async day<T extends { t: number }>(series: Series<T>, day: number, signal?: AbortSignal): Promise<Day<T>> {
    await setImmediate(); // the screener lives on this thread too: reading a cached day takes a few ms
    signal?.throwIfAborted();
    const cached = this.readCache(series, day);
    if (cached) return { day, rows: cached };
    const gap: HistoryGap = { date: dayName(day), reason: "absent" };
    if (day >= dayStart(this.now())) return { day, rows: [], gap }; // today's file cannot exist yet
    const file = await this.fetch(series, dayName(day));
    if (file.rejected !== undefined) return { day, rows: [], gap: { ...gap, reason: "rejected", detail: file.rejected } };
    if (file.rows.length === 0) return { day, rows: [], gap };
    this.writeCache(series, day, file.rows);
    return { day, rows: file.rows.map((r) => r.row) };
  }

  /**
   * Young days the archive could not give, newest first. A day without candles before a day with some is before the
   * coin's listing, and so are all the days before it: they are not asked for.
   */
  private async fillOverRest<T extends { t: number }>(series: Series<T>, loaded: Day<T>[], signal?: AbortSignal): Promise<void> {
    if (!series.rest) return;
    const oldest = dayStart(this.now()) - CFG.restDays * DAY_MS;
    let traded = false;
    for (const entry of loaded.toReversed()) {
      if (entry.day < oldest) return;
      if (entry.gap) {
        signal?.throwIfAborted();
        const rows = await series.rest(entry.day);
        if (rows.length === 0 && traded) return;
        if (rows.length > 0) {
          entry.rows = rows;
          entry.gap = undefined;
        }
      }
      traded ||= entry.rows.length > 0;
    }
  }

  /** Fills the cache from monthly files where they save requests: two instead of up to 62. */
  private async cacheMonths<T extends { t: number }>(series: Series<T>, days: number[], signal?: AbortSignal): Promise<void> {
    const missing = new Map<string, number[]>();
    for (const day of days) {
      if (monthEnd(monthName(day)) > this.now() || existsSync(this.path(series, day))) continue;
      const month = monthName(day);
      if (existsSync(monthMarkPath(this.root, series.symbol, series.name, month))) continue; // what it had is cached
      missing.set(month, [...(missing.get(month) ?? []), day]);
    }
    const months = [...missing].filter(([, absent]) => absent.length >= CFG.monthlyMinDays);
    await mapLimit(months, CFG.concurrency, async ([month]) => {
      signal?.throwIfAborted();
      const file = await this.fetch(series, month);
      if (!file.rows || file.rows.length === 0) return; // not out yet, or rejected: the daily files are asked for
      const byDay = new Map<number, ArchiveRow<T>[]>();
      for (const row of file.rows) {
        const day = dayStart(row.row.t);
        const rows = byDay.get(day);
        if (rows) rows.push(row);
        else byDay.set(day, [row]);
      }
      for (const [day, rows] of byDay) if (!existsSync(this.path(series, day))) this.writeCache(series, day, rows);
      writeFileSync(monthMarkPath(this.root, series.symbol, series.name, month), `${file.sha256}\n`);
    });
  }

  /** The verified rows of one file; no rows when there is no such file, `rejected` when it must not be used. */
  private async fetch<T extends { t: number }>(
    series: Series<T>, period: string,
  ): Promise<{ rows: ArchiveRow<T>[]; sha256?: string; rejected?: undefined } | { rows?: undefined; rejected: string }> {
    try {
      const file = await downloadArchive(series.symbol, series.name, period, this.opts);
      if (!file) return { rows: [] };
      return { rows: readPeriod(file.csv.toString("utf8"), series.format, period), sha256: file.sha256 };
    } catch (error) {
      if (!(error instanceof ArchiveRejectedError)) throw error;
      this.log.warn("archive: file rejected", { symbol: series.symbol, series: series.name, period, error: error.message });
      return { rejected: error.message };
    }
  }

  private path(series: { symbol: string; name: ArchiveSeries }, day: number): string {
    return cachePath(this.root, series.symbol, series.name, dayName(day));
  }

  /** Rows of a cached day; null when it is not cached or no longer reads. */
  private readCache<T extends { t: number }>(series: Series<T>, day: number): T[] | null {
    const path = this.path(series, day);
    if (!existsSync(path)) return null;
    try {
      const rows = readPeriod(readFileSync(path, "utf8"), series.format, dayName(day)).map((r) => r.row);
      if (rows.length === 0) throw new Error("the file is empty");
      return rows;
    } catch (error) {
      this.log.warn("archive: cached file is damaged, downloading it again", { path, error: String(error) });
      rmSync(path);
      return null;
    }
  }

  /** Written next to its place and renamed: a killed run leaves no half a day behind. */
  private writeCache<T extends { t: number }>(series: Series<T>, day: number, rows: ArchiveRow<T>[]): void {
    const path = this.path(series, day);
    const draft = `${path}.${randomUUID()}.tmp`;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(draft, `${[series.format.header, ...rows.map((r) => r.line)].join("\n")}\n`);
    renameSync(draft, path);
  }
}

/** Rows of a file that must be about `period`; candles in µs, as Binance's spot archives have them, fail here. */
function readPeriod<T extends { t: number }>(csv: string, format: ArchiveFormat<T>, period: string): ArchiveRow<T>[] {
  const from = Date.parse(period.length === 7 ? `${period}-01` : period);
  const to = period.length === 7 ? monthEnd(period) : from + DAY_MS;
  let rows: ArchiveRow<T>[];
  try {
    rows = parseArchive(csv, format);
  } catch (error) {
    throw new ArchiveRejectedError(error instanceof Error ? error.message : String(error));
  }
  const outside = rows.find((r) => r.row.t < from || r.row.t >= to);
  if (outside) throw new ArchiveRejectedError(`a row of ${outside.row.t} is outside ${period}`);
  return rows;
}

/** `work` over the items, at most `limit` at a time; results in the order of the items. The first error stops the rest. */
async function mapLimit<A, B>(items: readonly A[], limit: number, work: (item: A) => Promise<B>): Promise<B[]> {
  const results = new Array<B>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < items.length && !failed) {
      const i = next++;
      try {
        results[i] = await work(items[i]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
