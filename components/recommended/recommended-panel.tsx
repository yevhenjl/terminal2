"use client";

import { useEffect, useMemo } from "react";
import { tickerOf } from "@/lib/assets/search";
import { formatPct } from "@/lib/assets/view";
import { useNow } from "@/lib/chart/use-now";
import type { ImpulseRow } from "@/lib/screener/events";
import { minutesAgo, sortImpulses } from "@/lib/signals/signal-store";

export interface RecommendedPanelProps {
  impulses: readonly ImpulseRow[];
  activeSymbol: string;
  onSelect: (symbol: string) => void;
  onClose: () => void;
}

// One entry per grid column: symbol · direction · M₅ · R₅ · ΔOI 15 min · signal time (PRD §10.2; RVOL, SR
// and reversal are added by later tickets)
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_72px_64px_64px_80px_120px] items-center gap-2 px-4";

const oiTone = (pct: number | null) =>
  pct === null ? "text-muted-foreground" : pct > 0 ? "text-emerald-400" : pct < 0 ? "text-red-400" : "";

const timeOf = (ms: number) =>
  new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

/**
 * «Рекомендуемые» (PRD §4, §10.4): a 640 px panel sliding over the chart. Only the «Импульс ≥5%/5m»
 * tab exists so far; «Топ для скальпа» and the Breakout tabs arrive with their tickets. A row click
 * opens the symbol and leaves the panel open; Esc or `R` close it.
 */
export function RecommendedPanel({ impulses, activeSymbol, onSelect, onClose }: RecommendedPanelProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  const rows = useMemo(() => sortImpulses(impulses), [impulses]);
  const now = useNow(); // «сигнал X мин назад»

  return (
    <section
      className="absolute inset-y-0 right-0 z-20 flex w-[640px] max-w-full flex-col border-l border-border bg-background shadow-lg"
      data-testid="recommended-panel"
      aria-label="Рекомендуемые"
    >
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-border px-4">
        <h2 className="text-sm font-semibold">Рекомендуемые</h2>
        <button type="button" onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground" aria-label="Закрыть">
          Esc
        </button>
      </header>
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-2 text-xs" role="tablist" aria-label="Вкладки рекомендуемых">
        <button type="button" role="tab" aria-selected className="rounded-md bg-muted px-2 py-1 text-foreground">
          Импульс ≥5%/5m{rows.length > 0 ? ` ${rows.length}` : ""}
        </button>
      </div>
      <div className={`${COLUMNS} h-7 shrink-0 border-b border-border text-[11px] text-muted-foreground`} role="row">
        <span>Символ</span>
        <span>Направление</span>
        <span className="text-right">M₅</span>
        <span className="text-right">R₅</span>
        <span className="text-right" title="Изменение открытого интереса на Bybit за 15 минут">ΔOI 15м</span>
        <span className="text-right">Время сигнала</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" role="table" aria-label="Импульс ≥5%/5m">
        {rows.map((row) => {
          const tail = row.state === "tail";
          const color = tail ? "text-muted-foreground" : row.side === "long" ? "text-emerald-400" : "text-red-400";
          return (
            <div
              key={row.symbol}
              role="row"
              tabIndex={-1}
              data-testid="impulse-row"
              data-symbol={row.symbol}
              data-state={row.state}
              aria-current={row.symbol === activeSymbol ? "true" : undefined}
              onClick={() => onSelect(row.symbol)}
              className={`${COLUMNS} h-8 cursor-pointer text-xs hover:bg-muted/60 ${row.symbol === activeSymbol ? "bg-accent" : ""} ${tail ? "opacity-60" : ""}`}
            >
              <span className="truncate font-medium">⚡ {tickerOf(row.symbol)}</span>
              <span className={color}>{row.side === "long" ? "▲ вверх" : "▼ вниз"}</span>
              <span className={`text-right font-mono tabular-nums ${color}`}>{formatPct(row.m5Pct)}</span>
              <span className="text-right font-mono text-muted-foreground tabular-nums">{formatPct(row.r5Pct)}</span>
              <span
                className={`text-right font-mono tabular-nums ${oiTone(row.oiChg15mPct)}`}
                data-testid="impulse-oi"
              >
                {row.oiChg15mPct === null ? "нет данных" : formatPct(row.oiChg15mPct)}
              </span>
              <span className="text-right font-mono text-muted-foreground tabular-nums" title={timeOf(row.since)}>
                {tail ? `сигнал ${minutesAgo(row.since, now || row.since)} мин назад` : timeOf(row.since)}
              </span>
            </div>
          );
        })}
        {rows.length === 0 && (
          <p className="p-4 text-xs text-muted-foreground" data-testid="impulse-empty">
            Сейчас нет монет, прошедших ≥5% за 5 минут
          </p>
        )}
      </div>
    </section>
  );
}
