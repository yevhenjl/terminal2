"use client";

import { DEFAULTS } from "@/config/defaults";
import { tickerOf } from "@/lib/assets/search";
import { formatTurnover } from "@/lib/assets/view";
import { formatFunding8h } from "@/lib/chart/header-format";
import { plainPrice } from "@/lib/chart/price-format";
import type { InPlayEvent } from "@/lib/in-play/events";

const CFG = DEFAULTS.inPlay;
// # · symbol · 24h range · low – high · turnover · funding (PRD §10.8)
const COLUMNS = "grid grid-cols-[22px_minmax(0,1fr)_84px_176px_64px_88px] items-center gap-2 px-4";

const share = (pct: number) => `${pct.toLocaleString("ru-RU")}%`;

/**
 * «Монеты в игре» (PRD §10.8): the coins with the widest 24h range. The test found that they are likelier to make a big
 * move and nothing about its side, so no column, colour or order here may hint at one.
 */
export function InPlayTable({ inPlay, activeSymbol, onSelect }: {
  inPlay: InPlayEvent | null; activeSymbol: string; onSelect: (symbol: string) => void;
}) {
  const { movePct, hours, topPct, anyPct } = CFG.tested;
  return (
    <>
      <p className="shrink-0 border-b border-border px-4 py-1.5 text-[11px] text-muted-foreground" data-testid="in-play-note">
        {CFG.showTop} монет с самым большим размахом цены за 24 часа. С сентября по 22 декабря 2026 цена такой монеты за следующие {hours} часа
        уходила на {movePct}% и больше вверх или вниз в {share(topPct)} случаев, у любой монеты с оборотом от {formatTurnover(CFG.minQuoteVol24h)} в {share(anyPct)}.
        Сторону список не подсказывает.
      </p>
      <div className={`${COLUMNS} h-7 shrink-0 border-b border-border text-[11px] text-muted-foreground`} role="row">
        <span>#</span>
        <span>Символ</span>
        <span className="text-right" title="Максимум за 24 часа к минимуму за 24 часа, минус 1">Размах 24ч</span>
        <span className="text-right" title="Минимум и максимум цены за 24 часа">Мин – макс</span>
        <span className="text-right" title={`Оборот за 24 часа, USDT; в список попадают монеты от ${formatTurnover(CFG.minQuoteVol24h)}`}>Оборот</span>
        <span className="text-right" title="Funding, приведённый к 8 ч: плюс платят лонги, минус платят шорты. Направление цены он не предсказывает">Funding 8ч</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" role="table" aria-label="Монеты в игре">
        {inPlay?.rows.map((row, i) => (
          <div
            key={row.symbol}
            role="row"
            tabIndex={-1}
            data-testid="in-play-row"
            data-symbol={row.symbol}
            aria-current={row.symbol === activeSymbol ? "true" : undefined}
            onClick={() => onSelect(row.symbol)}
            className={`${COLUMNS} h-8 cursor-pointer text-xs hover:bg-muted/60 ${row.symbol === activeSymbol ? "bg-accent" : ""}`}
          >
            <span className="font-mono text-muted-foreground tabular-nums">{i + 1}</span>
            <span className="truncate font-medium">{tickerOf(row.symbol)}</span>
            <span className="text-right font-mono font-semibold tabular-nums" data-testid="in-play-range">{row.rangePct.toFixed(1)}%</span>
            <span className="truncate text-right font-mono text-muted-foreground tabular-nums" data-testid="in-play-low-high">
              {plainPrice(row.low24h)} – {plainPrice(row.high24h)}
            </span>
            <span className="text-right font-mono tabular-nums">{formatTurnover(row.quoteVolume24h)}</span>
            <span className="text-right font-mono tabular-nums" data-testid="in-play-funding">
              {formatFunding8h(row.funding8hPct === null ? null : row.funding8hPct / 100)}
            </span>
          </div>
        ))}
        {!inPlay?.rows.length && (
          <p className="p-4 text-xs text-muted-foreground" data-testid="in-play-empty">
            {inPlay ? `Сейчас нет монет с оборотом от ${formatTurnover(CFG.minQuoteVol24h)} USDT` : "Список появится, когда загрузятся данные за 24 часа"}
          </p>
        )}
      </div>
    </>
  );
}
