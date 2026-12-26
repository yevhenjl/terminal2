import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { fetchKlines } from "@/lib/chart/api-client";
import { isEditableTarget } from "@/lib/chart/hotkeys";
import type { ChartPlan, PlanEdits } from "@/lib/reversal/plan-lines";
import { calculatorPlan, calculatorRow, PositionCalculator, type CalculatorState } from "./calculator";
import type { Settings } from "@/lib/types";
import type { ManualPlan } from "./manual";

/** The calculator on the chart's symbol. */
export interface CalculatorView {
  state: CalculatorState;
  /** Null until the stop and the candles are there. */
  result: ManualPlan | null;
  row: ChartPlan | null;
}

export interface UseCalculatorOptions {
  symbol: string;
  edits: PlanEdits;
  riskUsdt: number;
  takerFeeBps: number;
  /** One take or in parts: levels dragged for one do not fit the other. */
  exitMode: Settings["exitMode"];
}

/** The manual position calculator (PRD §10.7); `view` is null while it is off or stands on another symbol. Esc ends it. */
export function useCalculator({ symbol, edits, riskUsdt, takerFeeBps, exitMode }: UseCalculatorOptions): { calculator: PositionCalculator; view: CalculatorView | null } {
  const [calculator] = useState(() => new PositionCalculator((of, tf, limit, signal, endTime) => fetchKlines(of, tf, limit, signal, endTime), edits));
  const current = useSyncExternalStore(calculator.subscribe, calculator.get, () => null);
  const state = current?.entry.symbol === symbol ? current : null;
  const view = useMemo(() => {
    if (!state) return null;
    const result = calculatorPlan(state, { riskUsdt, takerFeeBps, exitMode });
    return { state, result, row: result && calculatorRow(state, result) };
  }, [state, riskUsdt, takerFeeBps, exitMode]);
  useEffect(() => () => { const id = calculator.get()?.id; if (id) edits.set(id, null); }, [exitMode, calculator, edits]);

  const on = state !== null;
  useEffect(() => {
    if (!on) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isEditableTarget(e.target)) return;
      // an open panel takes the next Esc
      e.stopPropagation();
      calculator.cancel();
    };
    // on the document: after a drag or a menu on the chart, which take their Esc on the window, before the panels
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [on, calculator]);

  return { calculator, view };
}
