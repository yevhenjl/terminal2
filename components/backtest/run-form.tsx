"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DEFAULTS } from "@/config/defaults";
import type { BacktestStart } from "@/lib/backtest/client";
import { daysOfPeriod, formProblem, lastDays, parseSymbols, periodOf } from "@/lib/backtest/view";
import { tickerOf } from "@/lib/assets/search";
import type { BacktestParams, Settings } from "@/lib/types";

const CFG = DEFAULTS.backtest;
const CONTROL = "h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-sm scheme-dark";
const PRESETS = [7, 30, 90];
const EVENT_OPTIONS = [
  ["impulse5m", "Импульс ≥5% за 5 минут", undefined], ["breakout15m", "Пробой 15m", undefined],
  ["hint", "Подсказки", "Те, для которых хватает истории: без стакана, ликвидаций, спреда и funding"],
  ["ratingTop", `Топ-${CFG.topN} рейтинга`, "Каждые 5 минут по сделке на первых монетах рейтинга, в сторону рейтинга"],
  ["reversal", "Развороты", "Триггеры разворота по их плану: вход, SL, TP и время из него, а не из полей ниже. На всех монетах прогона, хотя терминал следит только за кандидатами и открытой монетой"],
] as const;
const percent = (bps: number) => String(Number((bps / 100).toFixed(8)));
type EventOption = (typeof EVENT_OPTIONS)[number][0];

function Labelled({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1" title={title}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** What to run (PRD §12.5). The entry is on 5m candles and the path on 1m ones whatever is chosen, so there is no timeframe. */
export function RunForm({ settings, last, busy, onStart }: {
  settings: Settings;
  /** The run to start from: the next one mostly changes one thing of it. The trader's coins and fee without one. */
  last: BacktestParams | null;
  /** The shown run is going: there is one at a time. */
  busy: boolean;
  onStart: (body: BacktestStart) => Promise<void>;
}) {
  const [top, setTop] = useState(last?.symbols === "top50");
  const [typed, setTyped] = useState(() => {
    const own = settings.favorites.length > 0 ? settings.favorites : [settings.lastSymbol];
    return (last && last.symbols !== "top50" ? last.symbols : own).map(tickerOf).join(", ");
  });
  const [days, setDays] = useState(() => (last ? daysOfPeriod(last) : lastDays(30, Date.now())));
  const [events, setEvents] = useState<readonly EventOption[]>(() => EVENT_OPTIONS.map(([event]) => event).filter((event) => last?.events.includes(event) ?? true));
  const [numbers, setNumbers] = useState(() => ({
    kTp: String(last?.kTp ?? CFG.kTp), kSl: String(last?.kSl ?? CFG.kSl), horizonBars: String(last?.horizonBars ?? CFG.horizonBars),
    fee: percent(last?.feeBps ?? settings.takerFeeBps), makerFee: percent(last?.makerFeeBps ?? CFG.feeBps.makerEntry.entry), slippage: percent(last?.slippageBps ?? CFG.slippageBps.defaultBps),
  }));
  const [execution, setExecution] = useState<BacktestParams["execution"]>(last?.execution ?? "takerTaker");
  const [calibrate, setCalibrate] = useState(last?.calibrate ?? false);
  const fitted = [events.includes("ratingTop") && "рейтинга", events.includes("reversal") && "оценки E"].filter(Boolean);
  const fits = calibrate && fitted.length > 0;
  const [problem, setProblem] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const submit = async () => {
    const symbols = top ? "top50" as const : parseSymbols(typed);
    const period = periodOf(days.first, days.last);
    const found = formProblem(symbols, period, events.length, fits);
    setProblem(found);
    if (found || !period) return;
    setStarting(true);
    const bps = (pct: string) => Number((Number(pct) * 100).toFixed(6));
    await onStart({
      symbols: symbols === "top50" ? symbols : symbols.symbols, ...period, events: [...events], kTp: Number(numbers.kTp), kSl: Number(numbers.kSl),
      horizonBars: Number(numbers.horizonBars), feeBps: bps(numbers.fee), makerFeeBps: bps(numbers.makerFee), slippageBps: bps(numbers.slippage), execution, calibrate: fits,
    });
    setStarting(false);
  };
  const number = (key: keyof typeof numbers, label: string, limits: { min: number; max: number; step?: number }, title?: string) => (
    <Labelled label={label} title={title}>
      <input
        type="number" required step="any" {...limits} className={CONTROL} value={numbers[key]}
        onChange={(e) => setNumbers({ ...numbers, [key]: e.target.value })}
      />
    </Labelled>
  );

  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void submit(); }} data-testid="backtest-form" aria-label="Новый прогон">
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs text-muted-foreground">Монеты</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="symbols" checked={!top} onChange={() => setTop(false)} />
          Свой список
        </label>
        {!top && (
          <textarea
            aria-label="Монеты через запятую" rows={2} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="BTC, ETH, SOL"
            className="rounded-md border border-input bg-transparent px-2 py-1 text-sm"
          />
        )}
        <label className="flex items-center gap-2 text-sm" title="По сегодняшнему обороту за 24 часа">
          <input type="radio" name="symbols" checked={top} onChange={() => setTop(true)} />
          Топ-{CFG.topSymbols} по объёму
        </label>
      </fieldset>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs text-muted-foreground">Период, дни по UTC</legend>
        <div className="flex gap-1">
          {PRESETS.map((n) => (
            <Button key={n} type="button" variant="outline" size="xs" onClick={() => setDays(lastDays(n, Date.now()))}>{n} дней</Button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input type="date" required aria-label="Первый день" className={CONTROL} value={days.first} onChange={(e) => setDays({ ...days, first: e.target.value })} />
          <input type="date" required aria-label="Последний день" className={CONTROL} value={days.last} onChange={(e) => setDays({ ...days, last: e.target.value })} />
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-xs text-muted-foreground">События</legend>
        {EVENT_OPTIONS.map(([event, label, title]) => (
          <label key={event} className="flex items-center gap-2 text-sm" title={title}>
            <input
              type="checkbox" checked={events.includes(event)}
              onChange={(e) => setEvents(e.target.checked ? [...events, event] : events.filter((x) => x !== event))}
            />
            {label}
          </label>
        ))}
        <label
          className={`flex items-center gap-2 text-sm ${fitted.length > 0 ? "" : "text-muted-foreground"}`}
          title="Ищет веса на 30 днях и проверяет их на следующих 7, затем сдвигается на неделю. Нужно не меньше 37 дней, прогон дольше. Настройки меняются, только если вы это подтвердите в отчёте"
        >
          <input type="checkbox" checked={fits} disabled={fitted.length === 0} onChange={(e) => setCalibrate(e.target.checked)} />
          Подобрать веса {fitted.length > 0 ? fitted.join(" и ") : "рейтинга"}
        </label>
      </fieldset>

      <div className="grid grid-cols-2 gap-2">
        {number("kTp", "Тейк, × ATR₅", { min: 0.1, max: 10 })}
        {number("kSl", "Стоп, × ATR₅", { min: 0.1, max: 10 })}
        {number("horizonBars", "Выход, свечей 5m", { min: 1, max: CFG.limits.horizonBars, step: 1 }, "Если за это время не задет ни тейк, ни стоп, сделка закрывается по рынку")}
        <Labelled label="Вход" title={`Лимит ставится по цене открытия свечи и ждёт ${CFG.makerFillBars} минуты; цена не прошла через него, значит сделки нет`}>
          <select className={CONTROL} value={execution} onChange={(e) => setExecution(e.target.value as BacktestParams["execution"])}>
            <option value="takerTaker">По рынку</option>
            <option value="makerEntry">Лимитом</option>
          </select>
        </Labelled>
        {number("fee", "Комиссия стороны, %", { min: 0, max: 1 }, "По рынку. Берётся дважды: на входе и на выходе")}
        {number("makerFee", "Комиссия лимита, %", { min: 0, max: 1 }, "За вход лимитом вместо комиссии по рынку. Нужна и при входе по рынку: сетка считает оба входа")}
        {number("slippage", "Проскальзывание, %", { min: 0, max: 1 }, "На всю сделку")}
      </div>

      {problem && <p role="alert" className="text-xs text-red-400" data-testid="form-problem">{problem}</p>}
      <Button type="submit" disabled={busy || starting}>{busy ? "Прогон идёт" : "Запустить"}</Button>
    </form>
  );
}
