"use client";

import { useMemo } from "react";
import { CalibrationView } from "@/components/backtest/calibration-view";
import { ReversalView } from "@/components/backtest/reversal-view";
import { RCurveChart } from "@/components/backtest/r-curve-chart";
import { TradeList } from "@/components/backtest/trade-list";
import { useTrades } from "@/lib/backtest/use-run";
import {
  bestCells, eventColor, eventLabel, eventsOf, eventTrade, EXECUTION, GRID_COLUMNS, gridRows, isReversal, listTrades, margin, paramsText, rCurve, scoreOf, shownEvents, strengthDeciles,
  symbolsText, type DecileRow, type PageView,
} from "@/lib/backtest/view";
import { DEFAULTS } from "@/config/defaults";
import { tickerOf } from "@/lib/assets/search";
import type { BacktestGap, BacktestGridCell, BacktestReport } from "@/lib/types";

const percent = (bps: number) => Number((bps / 100).toFixed(8));
const pct = (share: number) => `${(share * 100).toFixed(1)}%`;
const signed = (x: number) => `${x > 0 ? "+" : ""}${x.toFixed(2)}`;
const tone = (x: number) => (x > 0 ? "text-emerald-400" : x < 0 ? "text-red-400" : "");
const CELL = "px-2 py-1.5 text-right font-mono tabular-nums";
const HEAD = "px-2 py-1 text-right font-normal";

const REASON: Record<BacktestGap["reason"], string> = { absent: "нет данных", rejected: "файл отклонён", partial: "данные не полные" };
const SERIES: Record<BacktestGap["series"], string> = { "1m": "свечи 1m", "1h": "свечи 1h", "1d": "дневные свечи", metrics: "OI" };
const MIN_EVENTS = DEFAULTS.backtest.minEvents;

/** The report of a run that is done (PRD §12.5). The event picked in the table cuts everything below it. */
export function ReportView({ result, view, calibration, weightsOfE, onView, onCalibrated }: {
  result: BacktestReport; view: PageView; onView: (patch: Partial<PageView>) => void;
  /** The run whose calibration the rating works with now; null without one. */
  calibration: string | null;
  /** The run whose weights of E work now; null without one. */
  weightsOfE: string | null;
  onCalibrated: () => void;
}) {
  const { runId, params, metrics, warnings, disabled, gaps, symbols, grid, rating, reversal } = result;
  const events = eventsOf(metrics);
  const event = view.event !== null && events.includes(view.event) ? view.event : null;
  const shown = shownEvents(events, event);
  const { trades, error } = useTrades(runId, shown);
  const total = shown.reduce((sum, e) => sum + metrics[e].n, 0);
  const curves = useMemo(
    () => (trades ? shownEvents(eventsOf(metrics), event).map((e) => ({ event: e, points: rCurve(trades.filter((t) => t.event === e), params.from) })) : []),
    [metrics, trades, event, params.from],
  );
  const listed = useMemo(() => listTrades(trades ?? [], event, view.sort), [trades, event, view.sort]);
  const score = scoreOf(shown);
  const deciles = strengthDeciles(listed.filter((trade) => score.has(trade.event)));
  const compared = events.some((e) => metrics[e].baseline);
  const pick = (e: string) => onView({ event: e === event ? null : e, trade: null });

  return (
    <div className="flex flex-col gap-4" data-testid="backtest-report">
      <section className="flex flex-col gap-1 text-xs text-muted-foreground">
        <h2 className="text-sm font-semibold text-foreground" title={symbols.map(tickerOf).join(", ")}>{symbolsText(params.symbols)}</h2>
        <p>
          {paramsText(params)} · комиссия {params.execution === "makerEntry" ? `${percent(params.makerFeeBps)}% вход и ${percent(params.feeBps)}% выход` : `${percent(params.feeBps)}% на сторону`} · проскальзывание {percent(params.slippageBps)}% · вход {EXECUTION[params.execution]}
          {params.events.includes("impulse5m") && ` · импульс: ${params.impulseMode === "move" ? "движение от экстремума" : "размах"}`}
        </p>
        {warnings.map((warning) => <p key={warning} className="text-yellow-500" data-testid="backtest-warning">{warning}</p>)}
        <details>
          <summary className="cursor-pointer hover:text-foreground">Чего нет на истории: {disabled.length}{gaps.length > 0 && `, пропусков в данных: ${gaps.length}`}</summary>
          <ul className="mt-1 flex max-h-60 flex-col gap-0.5 overflow-y-auto" data-testid="backtest-disabled">
            {disabled.map(({ component, effect }) => <li key={component}><span className="text-foreground">{component}</span>: {effect}</li>)}
            {gaps.map((gap) => (
              <li key={`${gap.symbol}|${gap.series}|${gap.from}`}>
                <span className="text-foreground">{tickerOf(gap.symbol)}</span>, {SERIES[gap.series]}, {gap.from === gap.to ? gap.from : `${gap.from} – ${gap.to}`}: {REASON[gap.reason]}
              </li>
            ))}
          </ul>
        </details>
      </section>

      {events.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="backtest-no-trades">За этот период не было ни одной сделки.</p>
      ) : (
        <>
          <table className="w-full text-xs" data-testid="backtest-metrics">
            <caption className="sr-only">Метрики по типам событий, после издержек</caption>
            <thead className="text-muted-foreground">
              <tr className="border-b border-border">
                <th className="px-2 py-1 text-left font-normal">Событие</th>
                <th className={HEAD}>Сделок</th>
                <th className={HEAD} title="Доля сделок, закрытых по тейку">Успех</th>
                <th className={HEAD} title="Доля тейков, при которой издержки окупаются. Сравнивать с «Успех» можно, только когда мало сделок закрыто по времени">Нужно</th>
                <th className={HEAD} title="Издержки в среднем на сделку, в долях риска до стопа. Из среднего R они уже вычтены">Издержки, R</th>
                <th className={HEAD} title="Ожидание: средний результат сделки после издержек, в долях риска до стопа. Главная цифра таблицы. После ± ошибка: с вероятностью 95% настоящее среднее в этих пределах">Средний R</th>
                {compared && (
                  <>
                    <th className={HEAD} title="Тот же вход в ту же сторону в тот же момент на остальных монетах прогона, в среднем">Случайная монета</th>
                    <th className={HEAD} title="Насколько событие лучше входа на случайной монете. Серая разница меньше своей ошибки: её могло дать и везение. Разницу дают и сами издержки: на подвижных монетах они меньше в долях ATR. Угадано ли направление, покажет прогон, где обе комиссии и проскальзывание равны нулю">Разница</th>
                  </>
                )}
                <th className={HEAD} title="Прибыль всех прибыльных сделок / убыток всех убыточных">Профит-фактор</th>
                <th className={HEAD} title="Наибольшее падение кривой R от её максимума">Просадка, R</th>
                <th className={HEAD}>В сделке, мин</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => {
                const m = metrics[e];
                const trade = eventTrade(e);
                return (
                  <tr
                    key={e} onClick={() => pick(e)} data-testid="metrics-row" data-event={e}
                    className={`cursor-pointer border-b border-border/50 hover:bg-muted/60 ${e === event ? "bg-accent" : ""}`}
                  >
                    <th className="px-2 py-1.5 text-left font-medium">
                      <button type="button" aria-pressed={e === event} title={`${e === event ? "Показать все события" : "Показать ниже только это событие"}${trade ? `. Сделка: ${trade}` : ""}`} className="flex items-center gap-2 text-left">
                        <span className="h-0.5 w-3 rounded-full" style={{ background: eventColor(e) }} aria-hidden />
                        {eventLabel(e)}
                      </button>
                    </th>
                    <td className={CELL}>{m.n}</td>
                    <td className={CELL}>{pct(m.hitRate)}</td>
                    <td className={`${CELL} text-muted-foreground`} title={m.breakEvenHitRate > 1 ? "Издержки больше тейка: их не окупает и сделка, закрытая по нему" : undefined}>{m.breakEvenHitRate > 1 ? "> 100%" : pct(m.breakEvenHitRate)}</td>
                    <td className={`${CELL} text-muted-foreground`}>{m.costR === undefined ? "—" : m.costR.toFixed(2)}</td>
                    <td className={`${CELL} whitespace-nowrap font-semibold ${tone(m.avgR)}`}>{signed(m.avgR)}<Margin of={m.seR} /></td>
                    {compared && (
                      <>
                        <td className={`${CELL} text-muted-foreground`}>{m.baseline ? signed(m.baseline.avgR) : "—"}</td>
                        <td className={`${CELL} whitespace-nowrap ${m.baseline ? sure(m.baseline.edgeR, m.baseline.edgeSeR) : ""}`}>
                          {m.baseline ? <>{signed(m.baseline.edgeR)}<Margin of={m.baseline.edgeSeR} /></> : "—"}
                        </td>
                      </>
                    )}
                    <td className={CELL}>{m.profitFactor === null ? "—" : m.profitFactor.toFixed(2)}</td>
                    <td className={CELL}>{m.maxDdR.toFixed(2)}</td>
                    <td className={CELL}>{m.avgMinutes.toFixed(0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {rating && <CalibrationView result={{ ...result, rating }} applied={calibration === runId} onApplied={onCalibrated} />}

          {reversal && events.some(isReversal) && (event === null || isReversal(event)) && (
            <ReversalView runId={runId} reversal={reversal} applied={weightsOfE === runId} onApplied={onCalibrated} />
          )}

          {error && <p className="text-xs text-yellow-500" data-testid="backtest-trades-failed">Сделки не загружены: {error}. Пробую ещё раз…</p>}
          {trades === null && !error && <p className="text-xs text-muted-foreground" data-testid="backtest-trades-loading">Загружаю сделки: {total}</p>}
          {trades && trades.length < total && (
            <p className="text-xs text-yellow-500" data-testid="backtest-trades-cut">
              Сделок {total}, загружены первые {trades.length}. Кривая, децили и список только по ним, таблицы метрик и сетки по всем.
            </p>
          )}
          {shown.length === 0 && <p className="text-xs text-muted-foreground" data-testid="backtest-pick">Выберите событие в таблице, чтобы увидеть его сделки и кривую R.</p>}
          {trades && shown.length > 0 && (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
              <RCurveChart curves={curves} />
              <div className="flex flex-col gap-4">
                <DecileTable
                  title={score.title} rows={deciles}
                  empty={event === null || event.startsWith("breakout") ? "Нет сделок по Пробою." : "У этого события нет оценки."}
                />
              </div>
            </div>
          )}

          {grid.length > 0 && !(event !== null && isReversal(event)) && (event !== null ? <EventGrid grid={grid} event={event} /> : <BestCells grid={grid} events={events} />)}

          {trades && shown.length > 0 && (
            <TradeList
              trades={listed} sort={view.sort} opened={view.trade} onSort={(sort) => onView({ sort, trade: null })} onOpen={(trade) => onView({ trade })}
              note={event === null && shown.length < events.length ? "Сделки подсказок и рейтинга: выберите событие в таблице" : undefined}
            />
          )}
        </>
      )}
    </div>
  );
}

/** «±0.08» after an average, half its size; nothing when the run has too few days for it. */
function Margin({ of }: { of: number | null | undefined }) {
  const m = margin(of);
  return m === null ? null : <span className="ml-1 text-[10px] font-normal text-muted-foreground">±{m.toFixed(2)}</span>;
}

/** The colour of a number that is larger than its error; grey when it may be chance, or nobody can tell. */
const sure = (x: number, se: number | null) => (se !== null && Math.abs(x) > 2 * se ? tone(x) : "text-muted-foreground");

const cellTitle = (cell: BacktestGridCell) => [
  `${cell.n} сделок, успех ${pct(cell.hitRate)}`, `средний R ${signed(cell.avgR)}${cell.seR === null ? "" : ` ±${(2 * cell.seR).toFixed(2)}`}`,
  ...(cell.baseline ? [`случайная монета ${signed(cell.baseline.avgR)}`] : []),
].join("; ");

/** Every take, stop, time limit and execution of PRD §12.3 for one event: the average R of each. */
function EventGrid({ grid, event }: { grid: readonly BacktestGridCell[]; event: string }) {
  const [best] = bestCells(grid, [event]);
  return (
    <section data-testid="backtest-grid">
      <h3 className="text-xs font-medium">{eventLabel(event)}: средний R при других тейках, стопах и выходах</h3>
      <table className="mt-1 w-full max-w-3xl text-xs">
        <thead className="text-muted-foreground">
          <tr className="border-b border-border">
            <th className="px-2 py-1 text-left font-normal">Вход</th>
            <th className={HEAD}>Выход, свечей</th>
            {GRID_COLUMNS.map(({ kSl, kTp }) => <th key={`${kSl}|${kTp}`} className={HEAD}>TP {kTp} · SL {kSl}</th>)}
          </tr>
        </thead>
        <tbody>
          {gridRows(grid, event).map(({ execution, horizonBars, cells }) => (
            <tr key={`${execution}|${horizonBars}`} className="border-b border-border/50" data-testid="grid-row">
              <th className="px-2 py-1 text-left font-normal">{EXECUTION[execution]}</th>
              <td className={CELL}>{horizonBars}</td>
              {cells.map((cell, i) => (
                <td key={i} title={cell && cellTitle(cell)} className={`${CELL} ${cell ? tone(cell.avgR) : ""} ${cell && cell === best ? "font-semibold underline underline-offset-2" : ""}`}>
                  {cell ? signed(cell.avgR) : "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-xs text-muted-foreground">
        {best ? "Подчёркнута лучшая. Она выбрана по этим же сделкам, поэтому в другом периоде обычно хуже." : `Лучшая не отмечена: сделок меньше ${MIN_EVENTS}.`}
      </p>
    </section>
  );
}

/** The best cell of each event, and that it was picked with hindsight. */
function BestCells({ grid, events }: { grid: readonly BacktestGridCell[]; events: readonly string[] }) {
  const best = bestCells(grid, events);
  if (best.length === 0) return null;
  const good = best.filter(({ avgR, seR }) => seR !== null && avgR > 2 * seR);
  return (
    <section data-testid="backtest-best">
      <h3 className="text-xs font-medium">Лучшая настройка каждого события из {gridRows(grid, best[0].event).length * GRID_COLUMNS.length}</h3>
      <p className="mt-0.5 text-xs text-muted-foreground" data-testid="best-verdict">
        {good.length === 0 ? "Ни одна не даёт прибыли, которая была бы больше своей ошибки." : `Прибыль больше своей ошибки: ${good.map((cell) => eventLabel(cell.event)).join(", ")}. Настройка выбрана по этим же сделкам: проверьте её на другом периоде.`}
        {" "}Здесь только события, у которых не меньше {MIN_EVENTS} сделок.
      </p>
      <table className="mt-1 w-full max-w-3xl text-xs">
        <thead className="text-muted-foreground">
          <tr className="border-b border-border">
            <th className="px-2 py-1 text-left font-normal">Событие</th>
            <th className="px-2 py-1 text-left font-normal">Настройка</th>
            <th className={HEAD}>Сделок</th>
            <th className={HEAD}>Успех</th>
            <th className={HEAD}>Средний R</th>
            <th className={HEAD}>Разница со случайной</th>
          </tr>
        </thead>
        <tbody>
          {best.map((cell) => (
            <tr key={cell.event} className="border-b border-border/50" data-testid="best-row">
              <th className="px-2 py-1 text-left font-normal">{eventLabel(cell.event)}</th>
              <td className="px-2 py-1 text-muted-foreground">TP {cell.kTp} · SL {cell.kSl} · T {cell.horizonBars} · {EXECUTION[cell.execution]}</td>
              <td className={CELL}>{cell.n}</td>
              <td className={CELL}>{pct(cell.hitRate)}</td>
              <td className={`${CELL} whitespace-nowrap ${tone(cell.avgR)}`}>{signed(cell.avgR)}<Margin of={cell.seR} /></td>
              <td className={`${CELL} whitespace-nowrap ${cell.baseline ? sure(cell.baseline.edgeR, cell.baseline.edgeSeR) : ""}`}>
                {cell.baseline ? <>{signed(cell.baseline.edgeR)}<Margin of={cell.baseline.edgeSeR} /></> : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Calibration (PRD §12.4): a score earns its place only when both columns grow from the first decile to the last. */
function DecileTable({ title, rows, empty }: { title: string; rows: readonly (Omit<DecileRow, "from" | "to"> & Partial<DecileRow>)[]; empty?: string }) {
  return (
    <section data-testid="backtest-deciles">
      <h3 className="text-xs font-medium" title="Оценка полезна, если успех и средний R растут от первого дециля к десятому">{title}</h3>
      {rows.length === 0 ? <p className="mt-1 text-xs text-muted-foreground">{empty}</p> : (
        <table className="mt-1 w-full text-xs">
          <thead className="text-muted-foreground">
            <tr className="border-b border-border">
              <th className="px-2 py-1 text-left font-normal">Дециль</th>
              {rows[0].from !== undefined && <th className={HEAD}>Оценка</th>}
              <th className={HEAD}>Сделок</th>
              <th className={HEAD}>Успех</th>
              <th className={HEAD}>Средний R</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.decile} className="border-b border-border/50" data-testid="decile-row">
                <td className="px-2 py-0.5 font-mono tabular-nums">{row.decile}</td>
                {row.from !== undefined && row.to !== undefined && (
                  <td className="px-2 py-0.5 text-right font-mono text-muted-foreground tabular-nums">{Math.round(row.from)}–{Math.round(row.to)}</td>
                )}
                <td className="px-2 py-0.5 text-right font-mono tabular-nums">{row.n}</td>
                <td className="px-2 py-0.5 text-right font-mono tabular-nums">{pct(row.hitRate)}</td>
                <td className={`px-2 py-0.5 text-right font-mono tabular-nums ${tone(row.expectancyR)}`}>{signed(row.expectancyR)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
