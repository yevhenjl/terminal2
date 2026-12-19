"use client";

export interface RecommendedButtonProps {
  /** Active Signals. */
  count: number;
  /** Grows with every new Signal: a change restarts the pulse. */
  pulse: number;
  open: boolean;
  onToggle: () => void;
}

/** «Рекомендуемые» at the bottom of the right column (PRD §9): counter of active Signals, pulsing on a new one. */
export function RecommendedButton({ count, pulse, open, onToggle }: RecommendedButtonProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={open}
      aria-keyshortcuts="R"
      title="Рекомендуемые монеты (R)"
      data-testid="recommended-button"
      className={`flex h-9 w-full shrink-0 items-center justify-between border-t border-border px-3 text-xs ${
        open ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      <span>Рекомендуемые</span>
      <span
        key={pulse}
        data-testid="recommended-count"
        aria-label={`Активных сигналов: ${count}`}
        className={`min-w-5 rounded-full px-1.5 py-0.5 text-center font-mono tabular-nums ${
          count > 0 ? "bg-yellow-400 text-black" : "bg-muted text-muted-foreground"
        } ${pulse > 0 ? "signal-pulse" : ""}`}
      >
        {count}
      </span>
    </button>
  );
}
