// Backtest of the Signals, the Hints, the Scalp Rating and the Reversal Setups (PRD §12) from the console, with the engine of `POST /api/backtest`:
//   bun run backtest --symbols BTCUSDT,ETHUSDT [--days 30] [--until 2026-12-21] [--events breakout15m,impulse5m,hint,ratingTop,reversal]
//                    [--tp 1] [--sl 1] [--bars 12] [--fee 5] [--maker-fee 2] [--slippage 3] [--mode move|volatility] [--top 5]
//                    [--execution takerTaker|makerEntry] [--calibrate] [--json]
// `--calibrate` also fits the weights of the Scalp Rating and of E (needs ratingTop or reversal, and 37 days). `--symbols top50` takes the largest by today's turnover. History: data/archive, see scripts/archive.ts.
import { DAY_MS, dayName, dayStart } from "../lib/backtest/archive/files";
import { ArchiveLoader } from "../lib/backtest/archive/loader";
import { backtestRequest, calibrationProblem, finishedPeriod } from "../lib/backtest/params";
import { runBacktest } from "../lib/backtest/run";
import { topSymbols } from "../lib/backtest/top-symbols";
import type { BacktestDecile, RatingCalibration, RatingCalibrationStats, ReversalReport } from "../lib/types";

const SWITCHES = ["json", "calibrate"];
const FLAGS = ["symbols", "days", "until", "events", "tp", "sl", "bars", "fee", "maker-fee", "slippage", "mode", "top", "execution"];
const USAGE = `usage: bun run backtest --symbols BTCUSDT,ETHUSDT|top50 [--days 30] [--until YYYY-MM-DD] ${FLAGS.slice(3).map((f) => `[--${f} …]`).join(" ")} [--calibrate] [--json]`;

function fail(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(64);
}

const flags = new Map<string, string>();
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const json = args.includes("--json");
const calibrate = args.includes("--calibrate");
for (let i = 0; i < args.length; i++) {
  if (SWITCHES.some((name) => args[i] === `--${name}`)) continue;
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
  execution: flags.get("execution"), calibrate,
});
if (!request.success) fail(request.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"));
const params = finishedPeriod(request.data, Date.now()) ?? fail("no trade of this period could be over yet");
const problem = calibrationProblem(params);
if (problem) fail(problem);

const started = performance.now();
let shown = -1;
try {
  const resolved = params.symbols === "top50" ? await topSymbols() : params.symbols;
  const { trades, metrics, grid, calibration, rating, reversal, disabled, gaps, skipped, warnings } = await runBacktest({
    params, symbols: resolved, loader: new ArchiveLoader(),
    onProgress: (progress) => {
      const percent = Math.floor(progress * 100);
      if (json || percent === shown) return;
      shown = percent;
      process.stderr.write(process.stderr.isTTY ? `\r${percent}%` : percent % 25 === 0 ? `${percent}%\n` : "");
    },
  });
  if (json) {
    console.log(JSON.stringify({ params, symbols: resolved, metrics, grid, calibration, rating, reversal, disabled, gaps, skipped, warnings, trades }));
  } else {
    if (process.stderr.isTTY) process.stderr.write("\r");
    console.log(`${resolved.join(", ")}: ${new Date(params.from).toISOString().slice(0, 16)} – ${new Date(params.to).toISOString().slice(0, 16)} UTC, ${((performance.now() - started) / 1000).toFixed(1)} s`);
    console.table(Object.fromEntries(Object.entries(metrics).map(([event, m]) => [event, {
      "сделок": m.n, "успех %": percent(m.hitRate), "нужно %": percent(m.breakEvenHitRate), "средний R": round(m.avgR),
      "± ошибка": m.seR == null ? "—" : round(2 * m.seR), "случайная R": m.baseline ? round(m.baseline.avgR) : "—",
      "разница R": m.baseline ? round(m.baseline.edgeR) : "—", "± ошибка разницы": m.baseline?.edgeSeR == null ? "—" : round(2 * m.baseline.edgeSeR),
      "profit factor": m.profitFactor === null ? "—" : round(m.profitFactor), "просадка R": round(m.maxDdR), "минут": Math.round(m.avgMinutes),
    }])));
    if (rating) printCalibration(rating);
    if (reversal) printReversal(reversal);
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

function printReversal({ variants, deciles: byE, history, tp1BelowCosts, calibration: c }: ReversalReport): void {
  const side = (s: "long" | "short") => (s === "long" ? "лонг" : "шорт");
  const exit = { tp1: "весь на TP1", split: "частями" };
  const entry = { takerTaker: "по рынку", makerEntry: "лимитом" };
  console.log("\nРазвороты: сделки по плану");
  console.table(Object.fromEntries(variants.filter((v) => v.stats.n > 0).map((v) => [`${side(v.side)}, ${entry[v.execution]}, ${exit[v.exit]}${v.paying ? ", план окупает издержки" : ""}`, {
    ...stats(v.stats), "случайная R": v.stats.baseline ? round(v.stats.baseline.avgR) : "—",
    "разница до издержек": v.stats.baseline ? round(v.stats.baseline.grossEdgeR) : "—", "± ошибка разницы": v.stats.baseline ? error(v.stats.baseline.grossEdgeSeR) : "—",
  }])));
  for (const s of ["short", "long"] as const) {
    console.log(`Децили E, ${side(s)}: все сломы структуры`);
    console.table(deciles(byE[s], "E"));
    const h = history[s];
    if (h) console.log(`В единицах карточки плана, ${side(s)}: TP1 раньше SL в ${percent(h.tp1Share)}% (n = ${h.n}), ожидание ${round(h.expectancyR)} ± ${error(h.seR)} R; TP1 ближе издержек у ${percent(tp1BelowCosts[s] ?? 0)}% планов`);
  }
  if (!c) return;
  console.log("\nПодбор весов E: сделки с E от 60 на неделях проверки");
  console.table({
    "веса прогона": stats(c.current), "подобранные": stats(c.fitted), "подобранные без издержек": stats(c.grossFitted), "все сломы структуры": stats(c.any),
    "подобранные на обучении": stats(c.inSample),
  });
  console.table(Object.fromEntries(c.windows.map((w) => [day(w.from), { ...w.weights, "R на обучении": round(w.inSampleR), "R на проверке": round(w.outOfSampleR) }])));
  console.log("Децили E с подобранными весами: обучение");
  console.table(deciles(c.inSampleDeciles, "E"));
  console.log("Децили E с подобранными весами: проверка");
  console.table(deciles(c.deciles, "E"));
  console.log(`Предложение: ${weights(c.weights)}`);
  console.log(`Лучше весов прогона на ${round(c.gainR)} ± ${error(c.gainSeR)} R${c.verdict.overfit ? "; на обучении лучше, чем на проверке, больше чем на 30%" : ""}`);
  console.log(`Децили растут: ${c.verdict.monotonic ? "да" : "нет"}; E от 60 в плюсе: ${c.verdict.positive ? "да" : "нет"}; применять: ${c.passed ? "можно" : "не стоит"}\n`);
}

function printCalibration(c: RatingCalibration): void {
  const mode = (m: RatingCalibration["directionMode"]) => (m === "momentum" ? "инерция" : "откат");
  console.log("\nПодбор весов SR: топ на неделях проверки");
  console.table(Object.fromEntries(c.modes.flatMap((m) => [
    [`${mode(m.directionMode)}: веса прогона`, stats(m.current)], [`${mode(m.directionMode)}: подобранные`, stats(m.fitted)],
    [`${mode(m.directionMode)}: подобранные без издержек`, stats(m.grossFitted)], [`${mode(m.directionMode)}: все монеты`, stats(m.random)],
  ])));
  console.table(Object.fromEntries(c.windows.map((w) => [day(w.from), { ...w.weights, "R на обучении": round(w.inSampleR), "R на проверке": round(w.outOfSampleR) }])));
  console.log("Децили SR с подобранными весами");
  console.table(deciles(c.deciles, "SR"));
  console.log("Децили SR с весами прогона");
  console.table(deciles(c.currentDeciles, "SR"));
  console.log(`Предложение: ${mode(c.directionMode)}; ${weights(c.weights)}`);
  console.log(`Обучение ${round(c.inSampleR)} R, проверка ${round(c.outOfSampleR)} R${c.verdict.overfit ? ", разница больше 30%: веса подогнаны под обучение" : ""}`);
  console.log(`Лучше весов прогона на ${round(c.gainR)} ± ${error(c.gainSeR)} R`);
  console.log(`Децили растут: ${c.verdict.monotonic ? "да" : "нет"}; верхний дециль в плюсе: ${c.verdict.topPositive ? "да" : "нет"}; применять: ${c.passed ? "можно" : "не стоит"}\n`);
}

function weights(w: object): string {
  return Object.entries(w).map(([key, x]) => `${key} ${x}`).join(", ");
}
function day(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}
function error(se: number | null): number | string {
  return se === null ? "—" : round(2 * se);
}
function stats(s: RatingCalibrationStats) {
  return { "сделок": s.n, "успех %": percent(s.hitRate), "R после издержек": round(s.avgR), "± ошибка": error(s.seR), "R до издержек": round(s.grossR), "± ошибка ": error(s.grossSeR) };
}
function deciles(rows: BacktestDecile[], score: string) {
  return Object.fromEntries(rows.map((d) => [d.decile, {
    [score]: `${d.from}–${d.to}`, "сделок": d.n, "успех %": percent(d.hitRate), "R после издержек": round(d.expectancyR), "± ошибка": error(d.seR),
    "R до издержек": round(d.grossR), "± ошибка ": error(d.grossSeR),
  }]));
}
function percent(x: number): number {
  return Math.round(x * 1000) / 10;
}
function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}
