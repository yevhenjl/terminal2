"use client";

import { DEFAULTS } from "@/config/defaults";
import { tickerOf } from "@/lib/assets/search";
import { formatPct, formatTurnover } from "@/lib/assets/view";
import type { WakingEvent } from "@/lib/waking/events";
import { pumpsText } from "@/lib/waking/texts";

const CFG = DEFAULTS.waking;
// symbol · turnover to the usual · turnover of the hour · change 24h · range 24h · ΔOI 15 min · pumps a year · time and the change since (PRD §10.11)
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_64px_64px_72px_64px_72px_52px_92px] items-center gap-2 px-4";

const time = (ms: number) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * «Просыпаются» (PRD §10.11): coins that suddenly trade many times more than they usually do. As with «Монеты в игре» the test
 * found nothing about the side, so no colour or arrow here may hint at one.
 */
export function WakingTable({ waking, activeSymbol, onSelect }: {
  waking: WakingEvent | null; activeSymbol: string; onSelect: (symbol: string) => void;
}) {
  const { movePct, hours, listedPct, usualPct, strongPct, strongUsualPct } = CFG.tested;
  // after a start, a gap in the stream, or while the year of «Пампы» is loading
  const loading = waking !== null && waking.known < waking.total * 0.8;
  return (
    <>
      <p className="shrink-0 border-b border-border px-4 py-1.5 text-[11px] text-muted-foreground" data-testid="waking-note">
        Оборот за последний час в {CFG.minTimes} раз и больше выше обычного для этой монеты, а размах за сутки ещё меньше {CFG.maxRangePct}%.
        Список рано показывает, где началась торговля, но хода не обещает. С сентября по 26 декабря 2026 цена такой монеты за {hours} часа уходила
        на {movePct}% и больше вверх или вниз в {listedPct}% случаев, монеты с обычным оборотом и таким же размахом в {usualPct}%. Склонные к пампам (★)
        ходят сильнее всегда: {strongPct}% и {strongUsualPct}%. Сторону список не подсказывает, это не сигнал на вход.
      </p>
      <div className={`${COLUMNS} h-7 shrink-0 border-b border-border text-[11px] text-muted-foreground`} role="row">
        <span title="★ — первая группа вкладки «Пампы»: от 3 пампов по 50% за год и слабая связь с BTC. Такие стоят первыми">Символ</span>
        <span className="text-right" title="Оборот за последние 60 минут к обычному часу монеты: медиане за 7 дней">К обычн.</span>
        <span className="text-right" title={`Оборот за последние 60 минут, USDT; в список попадают монеты от ${formatTurnover(CFG.minHourTurnover)}`}>За час</span>
        <span className="text-right">Цена 24ч</span>
        <span className="text-right" title={`Максимум за 24 часа к минимуму за 24 часа, минус 1. От ${CFG.maxRangePct}% монета уходит из списка: дальше её показывают «Импульс» и «Монеты в игре»`}>Размах</span>
        <span className="text-right" title="Изменение открытого интереса на Bybit за 15 минут. О стороне оно не говорит">ΔOI 15м</span>
        <span className="text-right" title="Пампов от 30% за год, вкладка «Пампы»; «—»: меньше трёх, или та вкладка ещё загружается">Пампов</span>
        <span className="text-right" title="Когда монета попала в список и насколько цена ушла с тех пор; после перезапуска сервера — когда он увидел её впервые">С, ход</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" role="table" aria-label="Просыпаются">
        {waking?.rows.map((row) => (
          <div
            key={row.symbol}
            role="row"
            tabIndex={-1}
            data-testid="waking-row"
            data-symbol={row.symbol}
            aria-current={row.symbol === activeSymbol ? "true" : undefined}
            onClick={() => onSelect(row.symbol)}
            className={`${COLUMNS} h-8 cursor-pointer text-xs hover:bg-muted/60 ${row.symbol === activeSymbol ? "bg-accent" : ""}`}
          >
            <span className="truncate font-medium">
              {tickerOf(row.symbol)}
              {row.strong && <span className="ml-1 text-yellow-400" role="img" aria-label="склонна к пампам" title={`Склонна к пампам: ${pumpsText(row.pumps ?? 0)} за год`}>★</span>}
            </span>
            <span className="text-right font-mono font-semibold tabular-nums" data-testid="waking-times">×{Math.round(row.times)}</span>
            <span className="text-right font-mono tabular-nums">{formatTurnover(row.hourTurnover)}</span>
            <span className="text-right font-mono tabular-nums">{formatPct(row.change24hPct)}</span>
            <span className="text-right font-mono text-muted-foreground tabular-nums">{row.rangePct.toFixed(1)}%</span>
            <span className="text-right font-mono tabular-nums">{formatPct(row.oiChg15mPct)}</span>
            <span className="text-right font-mono tabular-nums">{row.pumps ?? "—"}</span>
            <span className="text-right font-mono text-muted-foreground tabular-nums" data-testid="waking-since">{time(row.since)}{row.sincePct !== null && ` ${formatPct(row.sincePct)}`}</span>
          </div>
        ))}
        {!waking?.rows.length && (
          <p className="p-4 text-xs text-muted-foreground" data-testid="waking-empty">
            {!waking ? "Список появится, когда загрузятся данные за 24 часа"
              : loading ? `Загружаются обороты за последний час: готово ${waking.known} из ${waking.total} монет`
                : "Сейчас ни одна монета не торгуется намного активнее обычного"}
          </p>
        )}
      </div>
    </>
  );
}
