import { TIMEFRAMES } from "@/lib/chart/timeframes";
import type { TF } from "@/lib/types";

export interface TfSwitcherProps {
  tf: TF;
  onChange: (tf: TF) => void;
}

// Hotkeys 1–4 (PRD §4) are shown on the buttons' tooltips
export function TfSwitcher({ tf, onChange }: TfSwitcherProps) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Таймфрейм" data-testid="tf-switcher">
      {TIMEFRAMES.map((option, i) => (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          aria-pressed={tf === option}
          title={`${option} (${i + 1})`}
          data-testid={`tf-${option}`}
          className={`rounded px-2 py-0.5 text-xs font-medium ${
            tf === option ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {option}
        </button>
      ))}
    </div>
  );
}
