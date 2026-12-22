"use client";

import { useEffect, useState } from "react";
import { formatCrosshairTime } from "@/lib/chart/time-format";
import { SEVERITY_STYLE } from "@/lib/hints/style";
import type { Hint, Severity } from "@/lib/types";

const FILTERS: (Severity | "all")[] = ["all", "info", "warning", "critical"];

export interface HintHistoryProps {
  /** Newest first. */
  history: readonly Hint[];
  hidden: boolean;
  onToggleHidden: () => void;
  /** Opens the Hint's symbol and scrolls its chart to the candle. */
  onSelect: (hint: Hint) => void;
  onClose: () => void;
}

/** The bell's panel (PRD §11.1): Hints of the session with a severity filter; a click scrolls the chart to the candle. */
export function HintHistory({ history, hidden, onToggleHidden, onSelect, onClose }: HintHistoryProps) {
  const [filter, setFilter] = useState<Severity | "all">("all");
  // Esc closes the panel (PRD §4 hotkey table)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  const shown = history.filter((h) => filter === "all" || h.severity === filter);
  return (
    <section
      className="absolute inset-y-0 right-0 z-20 flex w-80 flex-col gap-3 border-l border-border bg-background p-4 shadow-lg"
      data-testid="hint-history" aria-label="История подсказок"
    >
      <header className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Подсказки за сессию</h2>
        <button type="button" onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground" aria-label="Закрыть">
          Esc
        </button>
      </header>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={!hidden} onChange={onToggleHidden} />
        Показывать карточки на графике (H)
      </label>
      <div className="flex gap-1 text-xs" role="group" aria-label="Важность">
        {FILTERS.map((f) => (
          <button
            key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} data-testid={`hint-filter-${f}`}
            className={`rounded-md border px-2 py-0.5 ${filter === f ? "border-foreground" : "border-input text-muted-foreground hover:text-foreground"}`}
          >
            {f === "all" ? "Все" : SEVERITY_STYLE[f].label}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="text-xs text-muted-foreground">{history.length === 0 ? "Подсказок ещё не было" : "Нет подсказок такой важности"}</p>
      ) : (
        <ul className="-mx-2 min-h-0 flex-1 overflow-y-auto">
          {shown.map((hint) => (
            <li key={hint.id}>
              <button
                type="button" onClick={() => onSelect(hint)} title="Показать свечу на графике"
                className="flex w-full flex-col gap-0.5 rounded px-2 py-1.5 text-left text-xs hover:bg-accent"
                data-testid="hint-row" data-rule={hint.ruleId}
              >
                <span className="flex gap-2 text-muted-foreground">
                  <span className="font-mono" style={{ color: SEVERITY_STYLE[hint.severity].color }}>{hint.ruleId}</span>
                  <span>{hint.symbol}{hint.tf && ` ${hint.tf}`}</span>
                  <time className="ml-auto font-mono tabular-nums">{formatCrosshairTime(hint.ts / 1000)}</time>
                </span>
                {hint.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
