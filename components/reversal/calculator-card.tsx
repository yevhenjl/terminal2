"use client";

import { useSyncExternalStore } from "react";
import { DEFAULTS } from "@/config/defaults";
import { PlanNumbers } from "@/components/reversal/reversal-panel";
import { passWheel } from "@/lib/chart/pass-wheel";
import { plainPrice } from "@/lib/chart/price-format";
import type { CalculatorState } from "@/lib/reversal/calculator";
import type { ManualPlan } from "@/lib/reversal/manual";
import type { PlanEdits } from "@/lib/reversal/plan-lines";
import type { CalculatorView } from "@/lib/reversal/use-calculator";

const [R1, R2, R3] = DEFAULTS.reversal.manual.takesR;

export interface CalculatorCardProps {
  view: CalculatorView;
  edits: PlanEdits;
  /** Setting `depositUsdt`; 0 = not set. */
  depositUsdt: number;
  clockOffsetMs: number;
  onRetry: () => void;
  onClose: () => void;
}

/**
 * The card of the manual position calculator (PRD §10.7): what to click next, then the numbers of the plan and where its
 * takes come from. Only its buttons take the pointer.
 */
export function CalculatorCard({ view: { state, result, row }, edits, depositUsdt, clockOffsetMs, onRetry, onClose }: CalculatorCardProps) {
  const levels = useSyncExternalStore(edits.subscribe, () => edits.get(state.id), () => null);
  const plan = row && edits.apply(row);
  return (
    <section
      className="flex flex-col gap-1.5 rounded-md border border-border bg-background/85 px-2.5 py-2 text-[11px] leading-4 shadow"
      aria-label="Калькулятор позиции" data-testid="calculator-card"
    >
      <header className="flex items-baseline gap-2 text-xs">
        <span className="font-semibold">Калькулятор</span>
        {plan && <span className={plan.side === "long" ? "text-[#26a69a]" : "text-[#ef5350]"} data-testid="calculator-side">{plan.side === "long" ? "лонг" : "шорт"}</span>}
        <button
          type="button" onClick={onClose} onWheel={passWheel} title="Убрать калькулятор (Esc)" data-testid="calculator-close"
          className="pointer-events-auto ml-auto text-muted-foreground hover:text-foreground"
        >
          Esc ×
        </button>
      </header>
      {plan && result
        ? (
          <>
            <PlanNumbers
              plan={plan} symbol={state.entry.symbol} level={null} depositUsdt={depositUsdt} clockOffsetMs={clockOffsetMs}
              onReset={levels ? () => edits.set(state.id, null) : null}
            />
            <p className="text-muted-foreground" data-testid="calculator-takes">{takesNote(result, state)}</p>
          </>
        )
        : <Waiting state={state} onRetry={onRetry} />}
    </section>
  );
}

function Waiting({ state: { entry, sl, market }, onRetry }: { state: CalculatorState; onRetry: () => void }) {
  if (sl === null) {
    return (
      <p data-testid="calculator-step">
        Вход {plainPrice(entry.price)}. Кликните цену стопа: выше входа — шорт, ниже — лонг
      </p>
    );
  }
  if (market === "loading") return <p className="text-muted-foreground" data-testid="calculator-step">Считаю тейки…</p>;
  if (market === "failed") {
    return (
      <p className="text-yellow-500" data-testid="calculator-step">
        Свечи не загрузились, тейки не посчитать{" "}
        <button type="button" onClick={onRetry} onWheel={passWheel} className="pointer-events-auto rounded border border-border px-1.5 text-foreground" data-testid="calculator-retry">
          Повторить
        </button>
      </p>
    );
  }
  return <p className="text-yellow-500" data-testid="calculator-step">До этой свечи мало 5m истории: план не построить</p>;
}

/** Where the proposed takes come from, and what they were proposed without. */
function takesNote({ plan, takes }: ManualPlan, { market }: CalculatorState): string {
  const from = takes === "leg"
    ? `Тейки по колену ${plainPrice(plan.anchorA.price)} → ${plainPrice(plan.anchorB.price)}`
    : `Тейки ${R1}R / ${R2}R / ${R3}R, но не дальше сильной зоны: колена против сделки нет`;
  if (typeof market === "string") return from;
  const without = [market.candles1m === null && "VWAP и POC", market.zones === null && "зон старшего ТФ"].filter(Boolean);
  return without.length > 0 ? `${from}. Без ${without.join(" и ")}: данные не загрузились` : from;
}
