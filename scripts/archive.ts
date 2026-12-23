// History from data.binance.vision (PRD §12.1), the same loader the backtest uses:
//   bun run archive --symbols BTCUSDT,ETHUSDT [--days 30] [--until 2026-12-21] [--interval 1m]
//                                                                         candles and metrics into data/archive
//   bun run archive --check BTCUSDT [--date 2026-12-21]                     what the archive has for one day, by kind
// Another address of the same files: BINANCE_ARCHIVE=https://… (only the finished days; today comes over fapi.binance.com).
import { ArchiveRejectedError, downloadArchive } from "../lib/backtest/archive/download";
import { DAY_MS, dayName, dayStart, INTERVAL_MS, type ArchiveInterval, type ArchiveSeries } from "../lib/backtest/archive/files";
import { ArchiveLoader, type HistoryGap } from "../lib/backtest/archive/loader";

const USAGE = "usage: bun run archive --symbols BTCUSDT,ETHUSDT [--days 30] [--until YYYY-MM-DD] [--interval 1m] | --check BTCUSDT [--date YYYY-MM-DD]";

function fail(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(64);
}

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) fail(`--${name} needs a value`);
  return value;
}

const gapsText = (gaps: HistoryGap[]) =>
  gaps.length === 0 ? "" : `, days without all data: ${gaps.map((g) => `${g.date} (${g.detail ?? g.reason})`).join(", ")}`;

/** `YYYY-MM-DD` of a flag as the start of that UTC day. */
function dayFlag(name: string): number | undefined {
  const value = flag(name);
  if (value === undefined) return undefined;
  const day = /^\d{4}-\d\d-\d\d$/.test(value) ? Date.parse(value) : NaN;
  // some engines read 2026-02-30 as March 2
  return Number.isNaN(day) || dayName(day) !== value ? fail(`--${name} must be a date, YYYY-MM-DD`) : day;
}

/** The last `days` UTC days up to and including `last`. */
async function load(symbols: string[], days: number, last: number, interval: ArchiveInterval) {
  const loader = new ArchiveLoader();
  const to = last + DAY_MS;
  const from = to - days * DAY_MS;
  for (const symbol of symbols) {
    const started = performance.now();
    const candles = await loader.klines({ symbol, interval, from, to });
    const metrics = await loader.metrics({ symbol, from, to });
    const holes = candles.rows.filter((c, i) => i > 0 && c.t - candles.rows[i - 1].t > INTERVAL_MS[interval]).length;
    console.log(`${symbol}: ${((performance.now() - started) / 1000).toFixed(1)} s`);
    console.log(`  ${interval}: ${candles.rows.length} candles, holes: ${holes}${gapsText(candles.gaps)}`);
    console.log(`  metrics: ${metrics.rows.length} rows${gapsText(metrics.gaps)}`);
  }
}

async function check(symbol: string, date: string) {
  const kinds: ArchiveSeries[] = ["1m", "5m", "metrics", "bookDepth", "aggTrades"];
  for (const kind of kinds) {
    try {
      const file = await downloadArchive(symbol, kind, date);
      if (!file) {
        console.log(`${kind}: no file for ${date}`);
        continue;
      }
      let lines = 0;
      for (const byte of file.csv) if (byte === 10) lines++;
      const [first, second] = file.csv.subarray(0, 2000).toString("utf8").split("\n");
      console.log(`${kind}: ZIP ${kb(file.zipBytes)}, CSV ${kb(file.csv.length)}, ${lines} lines, SHA-256 matches`);
      console.log(`  ${first}\n  ${second}`);
    } catch (error) {
      if (!(error instanceof ArchiveRejectedError)) throw error;
      console.log(`${kind}: rejected, ${error.message}`);
    }
  }
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(0)} KB`;

const unknown = process.argv.slice(2).find((arg) => arg.startsWith("--") && !["symbols", "days", "until", "interval", "check", "date"].includes(arg.slice(2)));
if (unknown) fail(`unknown flag ${unknown}`);
const today = dayStart(Date.now());
const checked = flag("check");
let run: Promise<void>;
if (checked) {
  run = check(checked, dayName(dayFlag("date") ?? today - 2 * DAY_MS));
} else {
  const symbols = flag("symbols")?.split(",") ?? fail("--symbols or --check is missing");
  const days = Number(flag("days") ?? 30);
  if (!Number.isInteger(days) || days < 1) fail("--days must be a positive whole number");
  const interval = flag("interval") ?? "1m";
  if (!Object.hasOwn(INTERVAL_MS, interval)) fail(`--interval must be one of ${Object.keys(INTERVAL_MS).join(", ")}`);
  run = load(symbols, days, dayFlag("until") ?? today, interval as ArchiveInterval);
}
await run.catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
