"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef } from "react";
import { tickerOf } from "@/lib/assets/search";
import { eventColor, eventLabel, type ListedTrade, type TradeSort } from "@/lib/backtest/view";
import { momentHref } from "@/lib/chart/moment";
import { formatCrosshairTime } from "@/lib/chart/time-format";

const ROW_HEIGHT = 28;
const COLUMNS = "grid grid-cols-[104px_minmax(80px,1fr)_120px_64px_96px_96px_80px_64px_56px] items-center gap-2 px-3";
const OUTCOME = { 1: "тейк", 0: "время", [-1]: "стоп" } as const;
const SORTS: [TradeSort, string][] = [["newest", "Сначала новые"], ["best", "Лучшие"], ["worst", "Худшие"]];

/** A price as the trader reads it; the exit at a barrier is no multiple of the tick, so about six digits of it. */
const price = (x: number) => Number(x.toPrecision(6)).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 12 });

/** The trades of a run; a click opens the terminal at the moment of the Signal (PRD §12.5). */
export function TradeList({ trades, sort, opened, note, onSort, onOpen }: {
  trades: readonly ListedTrade[];
  sort: TradeSort;
  /** The trade whose chart was opened last: the list comes back to it. */
  opened: number | null;
  /** What the list leaves out. */
  note?: string;
  onSort: (sort: TradeSort) => void;
  onOpen: (index: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- as in the asset list: the virtualizer is not memoized
  const virtualizer = useVirtualizer({
    count: trades.length, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_HEIGHT, getItemKey: (i) => trades[i].index, overscan: 10,
  });
  const returned = useRef({ opened, trades });
  useEffect(() => {
    const at = returned.current.trades.findIndex((trade) => trade.index === returned.current.opened);
    if (at < 0) return;
    virtualizer.scrollToIndex(at, { align: "center" });
    scrollRef.current?.scrollIntoView({ block: "nearest" });
  }, [virtualizer]);

  return (
    <section aria-label="Сделки">
      <header className="mb-1 flex items-center gap-3 text-xs">
        <h3 className="font-medium">Сделки: {trades.length}</h3>
        <div className="flex gap-1" role="group" aria-label="Порядок">
          {SORTS.map(([value, label]) => (
            <button
              key={value} type="button" aria-pressed={sort === value} onClick={() => onSort(value)}
              className={`rounded-md border px-2 py-0.5 ${sort === value ? "border-foreground" : "border-input text-muted-foreground hover:text-foreground"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-muted-foreground">Клик открывает график на моменте сигнала{note && `. ${note}`}</span>
      </header>
      <div className="rounded-md border border-border text-xs">
        <div className={`${COLUMNS} h-7 border-b border-border text-muted-foreground`}>
          <span>Сигнал</span>
          <span>Монета</span>
          <span>Событие</span>
          <span>Сторона</span>
          <span className="text-right">Вход</span>
          <span className="text-right">Выход</span>
          <span className="pl-3" title="Чем закрылась сделка">Исход</span>
          <span className="text-right">R</span>
          <span className="text-right" title="Сила Пробоя в момент сигнала, у топа рейтинга SR">Сила</span>
        </div>
        <div ref={scrollRef} className="h-96 overflow-y-auto" data-testid="backtest-trades">
          <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map(({ index, key, start }) => {
              const trade = trades[index];
              const long = trade.side === "long";
              return (
                <a
                  key={key} href={momentHref({ symbol: trade.symbol, t: trade.signalTs, side: trade.side })} onClick={() => onOpen(trade.index)}
                  className={`${COLUMNS} absolute inset-x-0 font-mono tabular-nums hover:bg-muted/60 ${trade.index === opened ? "bg-accent" : ""}`}
                  style={{ height: ROW_HEIGHT, transform: `translateY(${start}px)` }}
                  data-testid="trade-row" data-trade={trade.index} data-signal-ts={trade.signalTs}
                >
                  <time>{formatCrosshairTime(trade.signalTs / 1000)}</time>
                  <span className="truncate font-sans font-medium">{tickerOf(trade.symbol)}</span>
                  <span className="flex min-w-0 items-center gap-1.5 font-sans" title={eventLabel(trade.event)}>
                    <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: eventColor(trade.event) }} aria-hidden />
                    <span className="truncate">{eventLabel(trade.event)}</span>
                  </span>
                  <span className={`font-sans ${long ? "text-emerald-400" : "text-red-400"}`}>{long ? "▲ лонг" : "▼ шорт"}</span>
                  <span className="text-right">{price(trade.entry)}</span>
                  <span className="text-right">{price(trade.exit)}</span>
                  <span className="pl-3 font-sans">{OUTCOME[trade.outcome]}</span>
                  <span className={`text-right ${trade.r > 0 ? "text-emerald-400" : "text-red-400"}`}>{trade.r > 0 ? "+" : ""}{trade.r.toFixed(2)}</span>
                  <span className="text-right text-muted-foreground">{trade.strength === null ? "—" : Math.round(trade.strength)}</span>
                </a>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
