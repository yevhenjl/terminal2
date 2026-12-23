"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { applyCalibration } from "@/lib/backtest/client";

const TEXT = {
  rating: {
    apply: "Применить веса и направление", ask: "Заменить веса и направление рейтинга в настройках?", applied: "Эти веса и направление сейчас действуют в рейтинге.",
  },
  reversal: {
    apply: "Применить веса E", ask: "Заменить веса оценки истощения E в настройках?", applied: "Эти веса сейчас действуют в оценке истощения E. Чтобы карточка плана показала их историю, запустите прогон без последних 30 дней этого: по ним веса подобраны.",
  },
} as const;

/** The settings change only here, and only after a second press. */
export function ApplyWeights({ runId, of, applied, onApplied }: {
  runId: string; of: "rating" | "reversal";
  /** The settings hold this very calibration. */
  applied: boolean;
  onApplied: () => void;
}) {
  const [state, setState] = useState<"idle" | "asked" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  if (applied) return <p className="text-xs text-muted-foreground" data-testid="calibration-applied">{TEXT[of].applied}</p>;
  const apply = async () => {
    setState("saving");
    setError(null);
    try {
      await applyCalibration(runId, of);
      onApplied();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setState("idle");
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {state === "idle" ? <Button size="sm" onClick={() => setState("asked")}>{TEXT[of].apply}</Button> : (
        <>
          <span>{TEXT[of].ask}</span>
          <Button size="sm" disabled={state === "saving"} onClick={() => void apply()}>Заменить</Button>
          <Button size="sm" variant="outline" disabled={state === "saving"} onClick={() => setState("idle")}>Отмена</Button>
        </>
      )}
      {error && <span role="alert" className="text-red-400" data-testid="calibration-error">Не применено: {error}</span>}
    </div>
  );
}
