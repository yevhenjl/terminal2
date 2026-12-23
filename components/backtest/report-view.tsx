"use client";

import { useMemo } from "react";
import { RCurveChart } from "@/components/backtest/r-curve-chart";
import { TradeList } from "@/components/backtest/trade-list";
import type { BacktestResult } from "@/lib/backtest/client";
import { eventColor, eventLabel, eventsOf, listTrades, paramsText, rCurve, strengthDeciles, symbolsText, type DecileRow, type PageView } from "@/lib/backtest/view";
import { tickerOf } from "@/lib/assets/search";
import type { BacktestGap } from "@/lib/types";

const percent = (bps: number) => Number((bps / 100).toFixed(8));
const pct = (share: number) => `${(share * 100).toFixed(1)}%`;
const signed = (x: number) => `${x > 0 ? "+" : ""}${x.toFixed(2)}`;
const tone = (x: number) => (x > 0 ? "text-emerald-400" : x < 0 ? "text-red-400" : "");
const CELL = "px-2 py-1.5 text-right font-mono tabular-nums";
const HEAD = "px-2 py-1 text-right font-normal";

const REASON: Record<BacktestGap["reason"], string> = { absent: "нет данных", rejected: "файл отклонён", partial: "данные не полные" };
const SERIES: Record<BacktestGap["series"], string> = { "1m": "свечи 1m", "1d": "дневные свечи", metrics: "OI" };

/** The report of a run that is done (PRD §12.5). The event picked in the table cuts everything below it. */
export function ReportView({ result, view, onView }: { result: BacktestResult; view: PageView; onView: (patch: Partial<PageView>) => void }) {
  const { params, metrics, trades, warnings, disabled, gaps, symbols } = result;
  const events = eventsOf(metrics);
  const event = view.event !== null && events.includes(view.event) ? view.event : null;
  const curves = useMemo(
    () => eventsOf(metrics).filter((e) => event === null || e === event)
      .map((e) => ({ event: e, points: rCurve(trades.filter((t) => t.event === e), params.from) })),
    [metrics, trades, event, params.from],
  );
  const listed = useMemo(() => listTrades(trades, event, view.sort), [trades, event, view.sort]);
  const deciles = useMemo(() => strengthDeciles(listed), [listed]);
  const pick = (e: string) => onView({ event: e === event ? null : e, trade: null });

  return (
    <div className="flex flex-col gap-4" data-testid="backtest-report">
      <section className="flex flex-col gap-1 text-xs text-muted-foreground">
        <h2 className="text-sm font-semibold text-foreground" title={symbols.map(tickerOf).join(", ")}>{symbolsText(params.symbols)}</h2>
        <p>
          {paramsText(params)} · комиссия {percent(params.feeBps)}% на сторону · проскальзывание {percent(params.slippageBps)}%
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
                <th className={HEAD} title="Ожидание: средний результат сделки после издержек, в долях риска до стопа. Главная цифра таблицы">Средний R</th>
                <th className={HEAD}>Сумма R</th>
                <th className={HEAD} title="Прибыль всех прибыльных сделок / убыток всех убыточных">Профит-фактор</th>
                <th className={HEAD} title="Наибольшее падение кривой R от её максимума">Просадка, R</th>
                <th className={HEAD}>В сделке, мин</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => {
                const m = metrics[e];
                return (
                  <tr
                    key={e} onClick={() => pick(e)} data-testid="metrics-row" data-event={e}
                    className={`cursor-pointer border-b border-border/50 hover:bg-muted/60 ${e === event ? "bg-accent" : ""}`}
                  >
                    <th className="px-2 py-1.5 text-left font-medium">
                      <button type="button" aria-pressed={e === event} title={e === event ? "Показать все события" : "Показать ниже только это событие"} className="flex items-center gap-2">
                        <span className="h-0.5 w-3 rounded-full" style={{ background: eventColor(e) }} aria-hidden />
                        {eventLabel(e)}
                      </button>
                    </th>
                    <td className={CELL}>{m.n}</td>
                    <td className={CELL}>{pct(m.hitRate)}</td>
                    <td className={`${CELL} text-muted-foreground`}>{pct(m.breakEvenHitRate)}</td>
                    <td className={`${CELL} font-semibold ${tone(m.avgR)}`}>{signed(m.avgR)}</td>
                    <td className={`${CELL} ${tone(m.avgR)}`}>{signed(m.avgR * m.n)}</td>
                    <td className={CELL}>{m.profitFactor === null ? "—" : m.profitFactor.toFixed(2)}</td>
                    <td className={CELL}>{m.maxDdR.toFixed(2)}</td>
                    <td className={CELL}>{m.avgMinutes.toFixed(0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
            <RCurveChart curves={curves} />
            <div className="flex flex-col gap-4">
              {result.calibration.length > 0 && <DecileTable title="По децилям SR" rows={result.calibration} />}
              <DecileTable title="По децилям силы Пробоя" rows={deciles} empty={event === "impulse5m" ? "У Импульса нет силы." : "Нет сделок по Пробою."} />
            </div>
          </div>

          <TradeList trades={listed} sort={view.sort} opened={view.trade} onSort={(sort) => onView({ sort, trade: null })} onOpen={(trade) => onView({ trade })} />
        </>
      )}
    </div>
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
