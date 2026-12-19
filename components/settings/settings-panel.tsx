"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import type { Settings } from "@/lib/types";

export interface SettingsPanelProps {
  settings: Settings;
  /** Reason the last save was refused, or null. */
  saveError: string | null;
  onChange: (patch: Partial<Settings>) => void;
  onClose: () => void;
}

// PRD §4 gear: the panel grows with the tickets that introduce settings. First ones: risk, Fibo, direction mode.
export function SettingsPanel({ settings, saveError, onChange, onClose }: SettingsPanelProps) {
  // Esc closes the panel (PRD §4 hotkey table)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <section
      className="absolute inset-y-0 right-0 z-20 flex w-80 flex-col gap-4 border-l border-border bg-background p-4 shadow-lg"
      data-testid="settings-panel"
      aria-label="Настройки"
    >
      <header className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Настройки</h2>
        <button type="button" onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground" aria-label="Закрыть">
          Esc
        </button>
      </header>

      <NumberField label="Риск на сделку, USDT" value={settings.riskUsdt} onCommit={(riskUsdt) => onChange({ riskUsdt })} />
      <SelectField
        label="Фибоначчи: ориентация" value={settings.fibOrientation}
        options={[["extension", "Продолжение"], ["retracement", "Откат"]]}
        onChange={(fibOrientation) => onChange({ fibOrientation })}
      />
      <SelectField
        label="Фибоначчи: якорь" value={settings.fibAnchor}
        options={[["candle", "Свеча"], ["swingLeg", "Колено"]]}
        onChange={(fibAnchor) => onChange({ fibAnchor })}
      />
      <SelectField
        label="Направление рейтинга" value={settings.directionMode}
        options={[["auto", "Авто"], ["momentum", "Импульс"], ["meanReversion", "Возврат к среднему"]]}
        onChange={(directionMode) => onChange({ directionMode })}
      />
      <SelectField
        label="Импульс ≥5%/5m: считать" value={settings.impulseMode}
        options={[["move", "Движение от экстремума"], ["volatility", "Волатильность (размах)"]]}
        onChange={(impulseMode) => onChange({ impulseMode })}
      />

      {saveError && (
        <p role="alert" className="text-xs text-red-500">Не сохранено: {saveError}</p>
      )}
    </section>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">{label}</label>
      {children}
    </div>
  );
}

const CONTROL = "h-8 rounded-md border border-input bg-transparent px-2 text-sm";

// Saves on blur or Enter, not per keystroke, so "2" on the way to "25" is never stored
function NumberField({ label, value, onCommit }: { label: string; value: number; onCommit: (value: number) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const parsed = Number(draft);
    if (draft !== null && draft.trim() !== "" && Number.isFinite(parsed) && parsed > 0 && parsed !== value) onCommit(parsed);
    setDraft(null); // show the stored value again (the new one, or the old one when the input was refused)
  };
  return (
    <Field label={label} id={id}>
      <input
        id={id} type="number" min="0" step="any" className={CONTROL}
        value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
      />
    </Field>
  );
}

function SelectField<T extends string>({
  label, value, options, onChange,
}: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
  const id = useId();
  return (
    <Field label={label} id={id}>
      <select id={id} className={CONTROL} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </Field>
  );
}
