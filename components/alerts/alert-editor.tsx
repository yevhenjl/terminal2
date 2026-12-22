import { DEFAULTS } from "@/config/defaults";
import type { AlertChange } from "@/lib/alerts/events";
import { TIMEFRAMES } from "@/lib/chart/timeframes";
import type { PriceAlert, TF } from "@/lib/types";

const KINDS: [PriceAlert["kind"], string][] = [["cross", "Любое"], ["crossUp", "Вверх"], ["crossDown", "Вниз"]];

// Half of the menu's height: it opens beside the line, but not beyond the top edge of the chart
const HALF_PX = 90;

export interface AlertEditorProps {
  alert: PriceAlert;
  /** Timeframe of the chart, the first choice for «по закрытию свечи». */
  chartTf: TF;
  /** Height of the alert's line on the chart, px. */
  y: number;
  onChange: (change: AlertChange) => void;
  onRemove: () => void;
  onClose: () => void;
}

/** The menu of one Price Alert (PRD §13.4): direction, by tick or by candle close, one-shot or repeating. Saves at once. */
export function AlertEditor({ alert, chartTf, y, onChange, onRemove, onClose }: AlertEditorProps) {
  const option = (on: boolean) => `rounded-md border px-2 py-0.5 ${on ? "border-foreground" : "border-input text-muted-foreground hover:text-foreground"}`;
  return (
    <section
      className="absolute left-14 z-20 flex w-64 flex-col gap-2 rounded-md border border-border bg-background p-3 text-xs shadow-lg"
      style={{ top: Math.max(8, y - HALF_PX) }} aria-label="Алерт" data-testid="alert-editor"
    >
      <header className="flex items-center justify-between font-semibold">
        <h2>Алерт {alert.price.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 12 })}</h2>
        <button type="button" onClick={onClose} className="font-normal text-muted-foreground hover:text-foreground" aria-label="Закрыть">Esc</button>
      </header>
      <div className="flex gap-1" role="group" aria-label="Пересечение">
        {KINDS.map(([kind, label]) => (
          <button key={kind} type="button" aria-pressed={alert.kind === kind} onClick={() => onChange({ kind })} className={option(alert.kind === kind)}>
            {label}
          </button>
        ))}
      </div>
      <div className="flex gap-1" role="group" aria-label="Срабатывает">
        <button
          type="button" aria-pressed={alert.trigger === "tick"} onClick={() => onChange({ trigger: "tick", tf: undefined })}
          className={option(alert.trigger === "tick")}
        >
          По тику
        </button>
        <button
          type="button" aria-pressed={alert.trigger === "close"} onClick={() => onChange({ trigger: "close", tf: alert.tf ?? chartTf })}
          className={option(alert.trigger === "close")}
        >
          По закрытию свечи
        </button>
      </div>
      {alert.trigger === "close" && (
        <div className="flex gap-1" role="group" aria-label="Таймфрейм свечи">
          {TIMEFRAMES.map((tf) => (
            <button key={tf} type="button" aria-pressed={alert.tf === tf} onClick={() => onChange({ tf })} className={option(alert.tf === tf)}>
              {tf}
            </button>
          ))}
        </div>
      )}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={alert.repeat} onChange={(e) => onChange({ repeat: e.target.checked })} />
        Повторять, не чаще раза в {DEFAULTS.alerts.repeatMin} мин
      </label>
      <button type="button" onClick={onRemove} className="self-start text-red-500 hover:underline">Удалить</button>
    </section>
  );
}
