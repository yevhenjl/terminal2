import { Worker } from "node:worker_threads";
import { DEFAULTS } from "@/config/defaults";
import type { BacktestGap, BacktestParams, BacktestReport, Candle, OIPoint, RatingCalibration, ReversalReport } from "@/lib/types";
import { DAY_MS, dayName, dayStart } from "./archive/files";
import type { ArchiveLoader, History, HistoryGap } from "./archive/loader";
import type { ArchiveMetrics } from "./archive/parse";
import { disabledFor } from "./disabled";
import { buffersOf, packMinutes, type SymbolHistory } from "./history";
import { byText } from "./order";
import { BAR_MS, longestBars } from "./params";
import type { RunTrade, SessionReply, SessionRequest, SessionResult } from "./session";

const CFG = DEFAULTS.backtest;
const DAILY_BARS = DEFAULTS.levels.historyBars["1d"];
const { benchmark: BENCHMARK, todDays: TOD_DAYS } = DEFAULTS.rating;

/** With fewer coins than this the baseline is not the market's average but that of a handful. */
const FEW_COINS = 5;

/** The backtest's thread as `run` sees it. */
export interface SessionThread {
  post(request: SessionRequest, transfer?: ArrayBuffer[]): void;
  /** Called once each; `onError` also when the thread ends before its work does. */
  listen(onReply: (reply: SessionReply) => void, onError: (error: Error) => void): void;
  stop(): void;
}

export function startThread(): SessionThread {
  const worker = new Worker(new URL("./worker.ts", import.meta.url));
  return {
    post: (request, transfer = []) => worker.postMessage(request, transfer),
    listen: (onReply, onError) => {
      worker.on("message", onReply);
      worker.on("error", onError);
      worker.on("exit", (code) => onError(new Error(`the backtest's thread ended with code ${code}`)));
    },
    stop: () => void worker.terminate(),
  };
}

export type RunResult = Pick<BacktestReport, "metrics" | "grid" | "calibration" | "rating" | "reversal" | "disabled" | "gaps" | "skipped" | "warnings"> & { trades: RunTrade[] };

/** The calibration in the progress of a run: as much as this many loads or replays of a coin. */
const CALIBRATION_WORK = 10;

export interface RunOptions {
  params: BacktestParams;
  /** The symbols of `params`, «top50» resolved. */
  symbols: readonly string[];
  loader: Pick<ArchiveLoader, "klines" | "metrics">;
  /** 0…1. */
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
  thread?: () => SessionThread;
}

/**
 * One backtest: loads the history on the calling thread (its REST limiter is the screener's, see `ArchiveLoader`) and
 * replays it on a thread of its own, a symbol at a time; the next symbol is loaded meanwhile. The same parameters over the
 * same history give the same result.
 */
export async function runBacktest({ params, symbols: chosen, loader, onProgress, signal, thread = startThread }: RunOptions): Promise<RunResult> {
  // the top 50 come in the order of today's turnover, and the last digit of a sum depends on the order
  const symbols = [...chosen].sort(byText);
  signal?.throwIfAborted();
  const worker = thread();
  const failure = Promise.withResolvers<never>();
  failure.promise.catch(() => {}); // it may come when nobody waits
  const abort = () => failure.reject(signal!.reason);
  signal?.addEventListener("abort", abort);

  let loaded = 0;
  let replayed = 0;
  let result: SessionResult | null = null;
  let answered = () => {};
  const total = 2 * symbols.length + (params.calibrate ? CALIBRATION_WORK : 0);
  const report = (part = 0) => onProgress?.((loaded + replayed + Math.min(1, part)) / total);
  worker.listen((reply) => {
    if (reply.type === "progress") return report(reply.part);
    if (reply.type === "calibrating") return onProgress?.((2 * symbols.length + CALIBRATION_WORK * reply.part) / total);
    if (reply.type === "result") result = reply.result;
    else {
      replayed++;
      report();
    }
    answered();
  }, failure.reject);
  /** Posts a request and waits for the reply that ends it. */
  const work = (request: SessionRequest, transfer?: ArrayBuffer[]) => {
    const answer = new Promise<void>((resolve) => { answered = resolve; });
    worker.post(request, transfer);
    return Promise.race([answer, failure.promise]);
  };

  const gaps: BacktestGap[] = [];
  const empty: string[] = [];
  try {
    worker.post({ type: "params", params });
    // BTC for β, RS, H20 and E; it may not be a coin of the run
    if (params.events.some((event) => event === "hint" || event === "ratingTop" || event === "reversal")) {
      const { rows, gaps: found } = await Promise.race([loadMinutes(loader, BENCHMARK, params, signal), failure.promise]);
      const minutes = packMinutes(rows);
      if (!symbols.includes(BENCHMARK)) gaps.push(...ranges(BENCHMARK, "1m", found));
      worker.post({ type: "benchmark", minutes }, buffersOf(minutes));
    }
    let next = symbols.length > 0 ? loadSymbol(loader, symbols[0], params, signal) : null;
    for (let i = 0; next; i++) {
      const { history, gaps: found } = await Promise.race([next, failure.promise]);
      loaded++;
      report();
      gaps.push(...found);
      if (history.minutes.t.length === 0) empty.push(history.symbol);
      next = i + 1 < symbols.length ? loadSymbol(loader, symbols[i + 1], params, signal) : null;
      next?.catch(() => {}); // told when its turn comes
      await work({ type: "symbol", history }, buffersOf(history.minutes));
    }
    await work({ type: "finish" });
  } finally {
    signal?.removeEventListener("abort", abort);
    worker.stop();
  }
  const { trades, metrics, grid, skipped, rating, reversal } = result!;
  return {
    trades, metrics, grid, skipped, rating, reversal, calibration: rating?.deciles ?? [], gaps, disabled: disabledFor(params),
    warnings: [...warningsOf(params, symbols, empty, gaps, skipped), ...calibrationWarnings(params, symbols.length - empty.length, rating, reversal)],
  };
}

const historyFrom = (params: BacktestParams) => dayStart(params.from) - CFG.leadDays * DAY_MS;

const loadMinutes = (loader: RunOptions["loader"], symbol: string, params: BacktestParams, signal?: AbortSignal): Promise<History<Candle>> =>
  // an event just before `to` enters after it
  loader.klines({ symbol, interval: "1m", from: historyFrom(params), to: params.to + (longestBars(params) + 1) * BAR_MS, signal });

/** Everything the replay of one symbol reads, and the days it lacks. */
async function loadSymbol(loader: RunOptions["loader"], symbol: string, params: BacktestParams, signal?: AbortSignal): Promise<{ history: SymbolHistory; gaps: BacktestGap[] }> {
  const from = historyFrom(params);
  const minutes = await loadMinutes(loader, symbol, params, signal);
  const none = { rows: [], gaps: [] };
  // an Impulse needs nothing but the minutes
  const more = params.events.some((event) => event !== "impulse5m") && minutes.rows.length > 0;
  const metrics: History<ArchiveMetrics> = more ? await loader.metrics({ symbol, from: dayStart(params.from) - DAY_MS, to: params.to, signal }) : none;
  const daily: History<Candle> = more
    ? await loader.klines({ symbol, interval: "1d", from: from - DAILY_BARS * DAY_MS, to: dayStart(params.to), signal }) : none;
  const hourly: History<Candle> = more && params.events.includes("ratingTop")
    ? await loader.klines({ symbol, interval: "1h", from: dayStart(params.from) - TOD_DAYS * DAY_MS, to: dayStart(params.to), signal }) : none;
  // before its first day the coin was not listed yet; a 1m day like that is told, because the period was asked for
  const listed = daily.rows.length > 0 ? dayName(daily.rows[0].t) : null;
  return {
    history: {
      symbol, from, minutes: packMinutes(minutes.rows), daily: daily.rows, oi: oiPoints(metrics.rows), hourly: hourly.rows,
      ratios: metrics.rows.flatMap(({ t, longShortRatio }) => (longShortRatio === null ? [] : [{ t, ratio: longShortRatio }])),
    },
    gaps: [
      ...ranges(symbol, "1m", minutes.gaps), ...ranges(symbol, "metrics", metrics.gaps),
      ...ranges(symbol, "1d", daily.gaps.filter((gap) => listed === null || gap.date > listed)),
      ...ranges(symbol, "1h", hourly.gaps.filter((gap) => listed === null || gap.date > listed)),
    ],
  };
}

/** The archive stamps a value with its moment, `openInterestHist` as the app keeps it with the open of the 5 minutes before. */
const oiPoints = (rows: readonly ArchiveMetrics[]): OIPoint[] =>
  rows.flatMap(({ t, oi, oiUsdt }) => (oi === null ? [] : [{ t: t - BAR_MS, oi, oiUsdt: oiUsdt ?? 0 }]));

/** Days of one reason in a row as one gap. */
export function ranges(symbol: string, series: BacktestGap["series"], gaps: readonly HistoryGap[]): BacktestGap[] {
  const out: BacktestGap[] = [];
  for (const { date, reason } of gaps) {
    const last = out.at(-1);
    if (last?.reason === reason && Date.parse(date) - Date.parse(last.to) === DAY_MS) last.to = date;
    else out.push({ symbol, series, from: date, to: date, reason });
  }
  return out;
}

function calibrationWarnings({ calibrate, topN, events }: BacktestParams, coins: number, rating: RatingCalibration | null, reversal: ReversalReport | null): string[] {
  if (!calibrate) return [];
  const out: string[] = [];
  const few = `в неделях проверки или в последних 30 днях меньше ${CFG.minEvents} сделок`;
  if (events.includes("ratingTop")) {
    if (!rating) out.push(`Веса рейтинга не подобраны: ${few}`);
    else if (coins < 2 * topN) out.push(`Веса рейтинга подобраны по ${coins} монетам: топ-${topN} это почти все они, и выбирать рейтингу не из чего`);
  }
  if (reversal && !reversal.calibration) out.push(`Веса оценки истощения E не подобраны: ${few}`);
  return out;
}

function warningsOf(params: BacktestParams, symbols: readonly string[], empty: readonly string[], gaps: readonly BacktestGap[], skipped: BacktestReport["skipped"]): string[] {
  const out: string[] = [];
  if (params.symbols === "top50") {
    out.push(`Топ-${CFG.topSymbols} взят по сегодняшнему обороту: монеты, которые с тех пор упали в обороте или сняты с торгов, в прогон не попали, и результат может быть завышен`);
  }
  const other = symbols.length - empty.length;
  if (params.baseline && other > 0 && other < FEW_COINS) {
    out.push(other === 1 ? "Сравнить со случайной монетой не с чем: в прогоне одна монета" : `Случайная монета выбирается только из монет прогона, а их ${other}: сравнение грубое`);
  }
  if (empty.length > 0) out.push(`Нет свечей за период: ${empty.join(", ")}`);
  const partial = new Set(gaps.filter((gap) => gap.series === "1m" && !empty.includes(gap.symbol)).map((gap) => gap.symbol));
  if (partial.size > 0) out.push(`Не за все дни есть свечи: ${[...partial].join(", ")}`);
  if (skipped.unfinished > 0) out.push(`Событий без сделки, потому что история кончается раньше неё: ${skipped.unfinished}`);
  if (skipped.hole > 0) out.push(`Событий без сделки из-за пропущенных минут: ${skipped.hole}`);
  if (skipped.unfilled > 0) {
    const offered = params.events.includes("reversal") ? " или план разворота его не предлагал" : "";
    out.push(`Событий без сделки, потому что цена не вернулась к лимиту${offered}: ${skipped.unfilled}`);
  }
  if (skipped.noAtr > 0) out.push(`Событий без сделки, потому что у новой монеты ещё нет ATR₅: ${skipped.noAtr}`);
  return out;
}
