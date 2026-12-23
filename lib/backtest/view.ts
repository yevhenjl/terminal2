// What the backtest page (PRD §12.5) works out from a report and its trades. Runs in the browser: nothing of the engine here.
import { DEFAULTS } from "@/config/defaults";
import { tickerOf } from "@/lib/assets/search";
import { symbolSchema } from "@/lib/exchange/symbol";
import { HINT_CATALOG } from "@/lib/hints/rules";
import type { BacktestGridCell, BacktestParams, BacktestReport, BacktestTrade } from "@/lib/types";
import { HINT_SIDES, isHistoryHint } from "./hint-sides";
import { byExit, byText } from "./order";
import { calibrationProblem } from "./params";

const DAY_MS = 86_400_000;

/**
 * The Signals, the top of the rating and the Triggers of the Reversal Setups in the order of the page, a Breakout by the names its states have in the terminal.
 * Each has its own colour, whatever else is shown.
 */
export const EVENTS: readonly { event: string; label: string; color: string }[] = [
  { event: "impulse5m", label: "Импульс", color: "#338ced" },
  { event: "breakout15m:preparing", label: "Готовится", color: "#e76624" },
  { event: "breakout15m:breaking", label: "Пробой", color: "#00a888" },
  { event: "breakout15m:confirmed", label: "Подтверждён", color: "#d28e05" },
  { event: "ratingTop", label: "Топ рейтинга", color: "#c75b9b" },
  { event: "reversal:short", label: "Разворот в шорт", color: "#8b7cf0" },
  { event: "reversal:long", label: "Разворот в лонг", color: "#5c9e31" },
];
const HINT_COLOR = "#9aa0a6"; // a dozen of them: their name tells them apart, and one is drawn at a time

const hintOf = (event: string) => {
  const id = event.startsWith("hint:") ? event.slice("hint:".length) : "";
  return isHistoryHint(id) ? id : null;
};
export const eventLabel = (event: string): string => {
  const hint = hintOf(event);
  return hint ? `${hint} ${HINT_CATALOG[hint].title.replace(/ \(.*\)$/, "")}` : (EVENTS.find((e) => e.event === event)?.label ?? event);
};
export const eventColor = (event: string): string => EVENTS.find((e) => e.event === event)?.color ?? HINT_COLOR;

/** The trade of an event when its row does not say it: that of a Hint, or by the plan of a Reversal Setup. */
export const eventTrade = (event: string): string | null => {
  const hint = hintOf(event);
  return isReversal(event) ? "по плану разворота, весь выход на TP1; тейк, стоп и время из формы на неё не влияют" : hint && HINT_SIDES[hint].text;
};
export const isReversal = (event: string): boolean => event.startsWith("reversal:");
const isBreakout = (event: string) => event.startsWith("breakout15m");
const isSignal = (event: string) => event === "impulse5m" || isBreakout(event) || isReversal(event);

/**
 * The events whose trades are shown below the table: the chosen one, else the Signals. The Hints and the rating have so many
 * trades that the browser should not load them all, and next to them the R curve of the rest is a flat line.
 */
export function shownEvents(events: readonly string[], chosen: string | null): string[] {
  if (chosen !== null) return [chosen];
  const signals = events.filter(isSignal);
  return signals.length > 0 || events.length !== 1 ? signals : [...events];
}

/** The events of a report, those of `EVENTS` first. */
export function eventsOf(metrics: BacktestReport["metrics"]): string[] {
  const rank = (event: string) => (EVENTS.findIndex((e) => e.event === event) + EVENTS.length + 1) % (EVENTS.length + 1);
  return Object.keys(metrics).sort((a, b) => rank(a) - rank(b) || byText(a, b));
}

export interface CurvePoint {
  /** UTC ms. */
  t: number;
  r: number;
}

/**
 * Sum of R after each moment trades closed at, from 0 at `from` on. In the order of the exits, as the drawdown of the
 * metrics is counted; trades that closed in the same minute are one point.
 */
export function rCurve(trades: readonly BacktestTrade[], from: number): CurvePoint[] {
  const points: CurvePoint[] = [{ t: from, r: 0 }];
  let sum = 0;
  for (const { exitTs, r } of [...trades].sort(byExit)) {
    sum += r;
    const last = points[points.length - 1];
    if (last.t === exitTs) last.r = sum;
    else points.push({ t: exitTs, r: sum });
  }
  return points;
}

/** The score whose deciles are shown for these events: that of one kind only, or two scales would be mixed. */
export function scoreOf(shown: readonly string[]): { title: string; has: (event: string) => boolean } {
  if (shown.length === 1 && shown[0] === "ratingTop") return { title: "Топ рейтинга по децилям SR", has: () => true };
  if (shown.length > 0 && shown.every(isReversal)) return { title: "Триггеры разворота по децилям E", has: () => true };
  return { title: "По децилям силы Пробоя", has: isBreakout };
}

export interface DecileRow {
  /** 1 (the weakest) … 10. */
  decile: number;
  n: number;
  hitRate: number;
  expectancyR: number;
  /** Lowest and highest score in it. */
  from: number;
  to: number;
}

/**
 * Trades by decile of the score they have (PRD §12.4): the Breakout Strength, SR for the top of the rating, or E for a Reversal Setup. Trades of
 * the same strength are never split between two deciles, so with many equal ones a decile may be missing.
 */
export function strengthDeciles(trades: readonly BacktestTrade[]): DecileRow[] {
  const scored = trades.flatMap((trade) => (trade.strength === null ? [] : [{ ...trade, strength: trade.strength }]))
    .sort((a, b) => a.strength - b.strength);
  const rows: DecileRow[] = [];
  let first = 0; // index of the first trade of this strength
  let takes = 0, sum = 0;
  scored.forEach(({ strength, outcome, r }, i) => {
    if (i > 0 && scored[i - 1].strength !== strength) first = i;
    const decile = Math.floor((first * 10) / scored.length) + 1;
    let row = rows.at(-1);
    if (row?.decile !== decile) {
      row = { decile, n: 0, hitRate: 0, expectancyR: 0, from: strength, to: strength };
      rows.push(row);
      takes = sum = 0;
    }
    row.n++;
    row.to = strength;
    row.hitRate = (takes += outcome === 1 ? 1 : 0) / row.n;
    row.expectancyR = (sum += r) / row.n;
  });
  return rows;
}

const GRID = DEFAULTS.backtest.grid;
const MIN_EVENTS = DEFAULTS.backtest.minEvents;

export interface GridRow {
  execution: BacktestParams["execution"];
  horizonBars: number;
  /** By stop, then take: the order of `GRID_COLUMNS`. */
  cells: (BacktestGridCell | undefined)[];
}
export const GRID_COLUMNS: readonly { kSl: number; kTp: number }[] = GRID.kSl.flatMap((kSl) => GRID.kTp.map((kTp) => ({ kSl, kTp })));

/** The grid of one event as a table: a row for each execution and time limit. */
export function gridRows(grid: readonly BacktestGridCell[], event: string): GridRow[] {
  const own = grid.filter((cell) => cell.event === event);
  return (["takerTaker", "makerEntry"] as const).flatMap((execution) => GRID.horizonBars.map((horizonBars) => ({
    execution, horizonBars,
    cells: GRID_COLUMNS.map(({ kSl, kTp }) => own.find((c) => c.execution === execution && c.horizonBars === horizonBars && c.kSl === kSl && c.kTp === kTp)),
  })));
}

/** The best cell of every event, for those with enough trades to tell, in the order of `events`. */
export const bestCells = (grid: readonly BacktestGridCell[], events: readonly string[]): BacktestGridCell[] =>
  events.flatMap((event) => {
    const known = grid.filter((cell) => cell.event === event && cell.n >= MIN_EVENTS);
    return known.length === 0 ? [] : [known.reduce((best, cell) => (cell.avgR > best.avgR ? cell : best))];
  });

/** The 95% interval about an average: two standard errors. Null when the run has too few days. */
export const margin = (se: number | null | undefined): number | null => (se == null ? null : 2 * se);

export const EXECUTION: Record<BacktestParams["execution"], string> = { takerTaker: "по рынку", makerEntry: "лимитом" };

/** Symbols typed by hand: «btc, SOL» → BTCUSDT, SOLUSDT; what cannot be a symbol goes to `bad`. */
export function parseSymbols(text: string): { symbols: string[]; bad: string[] } {
  const typed = text.split(/[\s,;]+/).filter(Boolean).map((s) => s.toUpperCase());
  const symbols = typed.map((s) => (/.USD[TC]$/.test(s) ? s : `${s}USDT`));
  const good = (s: string) => symbolSchema.safeParse(s).success;
  return { symbols: [...new Set(symbols.filter(good))], bad: typed.filter((_, i) => !good(symbols[i])) };
}

/** Days `YYYY-MM-DD` (UTC, both included) as the period of a run; null when they do not read or are the wrong way round. */
export function periodOf(first: string, last: string): { from: number; to: number } | null {
  const from = Date.parse(first);
  const to = Date.parse(last) + DAY_MS;
  return from < to ? { from, to } : null;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The first and the last day of a run's period. */
export const daysOfPeriod = ({ from, to }: Pick<BacktestParams, "from" | "to">): { first: string; last: string } => ({ first: day(from), last: day(to - 1) });

/** The last `days` finished UTC days: their first and last one. */
export function lastDays(days: number, nowMs: number): { first: string; last: string } {
  return { first: day(nowMs - days * DAY_MS), last: day(nowMs - DAY_MS) };
}

const LIMITS = DEFAULTS.backtest.limits;

/** Why the form's symbols and period cannot be run, in words for the trader; null when they can. */
export function formProblem(symbols: { symbols: string[]; bad: string[] } | "top50", period: ReturnType<typeof periodOf>, events: number, calibrate = false): string | null {
  if (symbols !== "top50") {
    if (symbols.bad.length > 0) return `Не похоже на символ: ${symbols.bad.join(", ")}`;
    if (symbols.symbols.length === 0) return "Впишите хотя бы одну монету";
    if (symbols.symbols.length > LIMITS.symbols) return `Не больше ${LIMITS.symbols} монет за прогон`;
  }
  if (!period) return "Начало периода должно быть не позже конца";
  if (period.to - period.from > LIMITS.days * DAY_MS) return `Не больше ${LIMITS.days} дней за прогон`;
  const short = calibrationProblem({ calibrate, ...period });
  if (short) return short;
  return events === 0 ? "Выберите хотя бы один тип событий" : null;
}

/** «BTC, ETH, SOL и ещё 7» or «Топ-50 по объёму». */
export function symbolsText(symbols: BacktestParams["symbols"]): string {
  if (symbols === "top50") return `Топ-${DEFAULTS.backtest.topSymbols} по объёму`;
  const shown = symbols.slice(0, 3).map(tickerOf).join(", ");
  return symbols.length > 3 ? `${shown} и ещё ${symbols.length - 3}` : shown;
}

const dayMonth = (t: number) => day(t).slice(5).split("-").reverse().join(".");

/** «23.11–22.12 · TP 1 · SL 1 · T 12»: the days are UTC, both included. A Reversal Setup has the barriers of its plan. */
export const paramsText = ({ from, to, kTp, kSl, horizonBars, execution, events }: BacktestParams): string =>
  `${dayMonth(from)}–${dayMonth(to - 1)} · ${events.every((event) => event === "reversal") ? "развороты по плану" : `TP ${kTp} · SL ${kSl} · T ${horizonBars}`}${execution === "makerEntry" ? " · лимит" : ""}`;

export type TradeSort = "newest" | "best" | "worst";

/** What the page shows; kept in its address. */
export interface PageView {
  run: string | null;
  /** The event type everything below the metrics is cut to; null for all of them. */
  event: string | null;
  sort: TradeSort;
  /** The trade whose chart was opened last: its place in the order of the entries. */
  trade: number | null;
}

export function readPageView(params: { get(name: string): string | null }): PageView {
  const sort = params.get("sort");
  const trade = params.get("trade");
  return {
    run: params.get("run"), event: params.get("event"), sort: sort === "best" || sort === "worst" ? sort : "newest",
    trade: trade !== null && /^\d+$/.test(trade) ? Number(trade) : null,
  };
}

/** The address' query of a view, without what is as by default. */
export function pageSearch({ run, event, sort, trade }: PageView): string {
  const params = new URLSearchParams();
  if (run !== null) params.set("run", run);
  if (event !== null) params.set("event", event);
  if (sort !== "newest") params.set("sort", sort);
  if (trade !== null) params.set("trade", String(trade));
  return params.size > 0 ? `?${params}` : "";
}

/** A trade with its place in the order of the entries, by which the address names it. */
export type ListedTrade = BacktestTrade & { index: number };

const SORTS: Record<TradeSort, (a: ListedTrade, b: ListedTrade) => number> = {
  newest: (a, b) => b.signalTs - a.signalTs || a.index - b.index,
  best: (a, b) => b.r - a.r || a.index - b.index,
  worst: (a, b) => a.r - b.r || a.index - b.index,
};

export const listTrades = (trades: readonly BacktestTrade[], event: string | null, sort: TradeSort): ListedTrade[] =>
  trades.map((trade, index) => ({ ...trade, index })).filter((trade) => event === null || trade.event === event).sort(SORTS[sort]);
