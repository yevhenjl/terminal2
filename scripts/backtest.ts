// Backtest of the Signals, the Hints and the Scalp Rating (PRD §12) from the console, with the engine of `POST /api/backtest`:
//   bun run backtest --symbols BTCUSDT,ETHUSDT [--days 30] [--until 2026-12-21] [--events breakout15m,impulse5m,hint,ratingTop]
//                    [--tp 1] [--sl 1] [--bars 12] [--fee 5] [--maker-fee 2] [--slippage 3] [--mode move|volatility] [--top 5]
//                    [--execution takerTaker|makerEntry] [--json]
// `--symbols top50` takes the largest by today's turnover. History: data/archive, see scripts/archive.ts.
import { DAY_MS, dayName, dayStart } from "../lib/backtest/archive/files";
import { ArchiveLoader } from "../lib/backtest/archive/loader";
import { backtestRequest, finishedPeriod } from "../lib/backtest/params";
import { runBacktest } from "../lib/backtest/run";
import { topSymbols } from "../lib/backtest/top-symbols";

const FLAGS = ["symbols", "days", "until", "events", "tp", "sl", "bars", "fee", "maker-fee", "slippage", "mode", "top", "execution"];
const USAGE = `usage: bun run backtest --symbols BTCUSDT,ETHUSDT|top50 [--days 30] [--until YYYY-MM-DD] ${FLAGS.slice(3).map((f) => `[--${f} …]`).join(" ")} [--json]`;

function fail(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(64);
}

const flags = new Map<string, string>();
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const json = args.includes("--json");
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--json") continue;
  const name = args[i].replace(/^--/, "");
  if (!args[i].startsWith("--") || !FLAGS.includes(name)) fail(`unknown argument ${args[i]}`);
  const value = args[++i];
  if (value === undefined || value.startsWith("--")) fail(`--${name} needs a value`);
  flags.set(name, value);
}
const number = (name: string) => (flags.has(name) ? Number(flags.get(name)) : undefined);
const list = (name: string) => flags.get(name)?.split(",");

const until = flags.get("until");
const last = until === undefined ? dayStart(Date.now()) : Date.parse(until);
if (Number.isNaN(last) || (until !== undefined && dayName(last) !== until)) fail("--until must be a date, YYYY-MM-DD");
const days = number("days") ?? 30;
if (!Number.isInteger(days) || days < 1) fail("--days must be a positive whole number");
const symbols = flags.get("symbols") ?? fail("--symbols is missing");

const request = backtestRequest.safeParse({
  symbols: symbols === "top50" ? symbols : symbols.split(","),
  from: last + DAY_MS - days * DAY_MS, to: last + DAY_MS,
  events: list("events"), kTp: number("tp"), kSl: number("sl"), horizonBars: number("bars"),
  feeBps: number("fee"), makerFeeBps: number("maker-fee"), slippageBps: number("slippage"), impulseMode: flags.get("mode"), topN: number("top"),
  execution: flags.get("execution"),
});
if (!request.success) fail(request.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"));
const params = finishedPeriod(request.data, Date.now()) ?? fail("no trade of this period could be over yet");

const started = performance.now();
let shown = -1;
try {
  const resolved = params.symbols === "top50" ? await topSymbols() : params.symbols;
  const { trades, metrics, grid, disabled, gaps, skipped, warnings } = await runBacktest({
    params, symbols: resolved, loader: new ArchiveLoader(),
    onProgress: (progress) => {
      const percent = Math.floor(progress * 100);
      if (json || percent === shown) return;
      shown = percent;
      process.stderr.write(process.stderr.isTTY ? `\r${percent}%` : percent % 25 === 0 ? `${percent}%\n` : "");
    },
  });
  if (json) {
    console.log(JSON.stringify({ params, symbols: resolved, metrics, grid, disabled, gaps, skipped, warnings, trades }));
  } else {
    if (process.stderr.isTTY) process.stderr.write("\r");
    console.log(`${resolved.join(", ")}: ${new Date(params.from).toISOString().slice(0, 16)} – ${new Date(params.to).toISOString().slice(0, 16)} UTC, ${((performance.now() - started) / 1000).toFixed(1)} s`);
    console.table(Object.fromEntries(Object.entries(metrics).map(([event, m]) => [event, {
      "сделок": m.n, "успех %": percent(m.hitRate), "нужно %": percent(m.breakEvenHitRate), "средний R": round(m.avgR),
      "± ошибка": m.seR == null ? "—" : round(2 * m.seR), "случайная R": m.baseline ? round(m.baseline.avgR) : "—",
      "разница R": m.baseline ? round(m.baseline.edgeR) : "—", "± ошибка разницы": m.baseline?.edgeSeR == null ? "—" : round(2 * m.baseline.edgeSeR),
      "profit factor": m.profitFactor === null ? "—" : round(m.profitFactor), "просадка R": round(m.maxDdR), "минут": Math.round(m.avgMinutes),
    }])));
    if (trades.length === 0) console.log("Сделок нет");
    for (const { component, effect } of disabled) console.log(`Отключено: ${component}. ${effect}`);
    for (const { symbol, series, from, to, reason } of gaps) console.log(`Пропуск: ${symbol} ${series} ${from === to ? from : `${from} – ${to}`} (${reason})`);
    for (const warning of warnings) console.log(`Внимание: ${warning}`);
  }
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

function percent(x: number): number {
  return Math.round(x * 1000) / 10;
}
function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}
