"use client";

import { useState } from "react";
import { passWheel } from "@/lib/chart/pass-wheel";
import { plainPrice } from "@/lib/chart/price-format";
import type { JournalTrade } from "@/lib/trades/trade";
import type { ReversalPlan } from "@/lib/types";

export type OnRecord = (plan: ReversalPlan) => Promise<JournalTrade>;

/** «Записать» of the calculator's card: the plan goes to «Журнал», which follows it to the end. One record per plan, `trade` once there is one; give it a new `key` for the next plan. */
export function RecordButton({ plan, trade, onRecord }: { plan: ReversalPlan; trade?: JournalTrade; onRecord: OnRecord }) {
  const [state, setState] = useState<"idle" | "busy" | { error: string }>("idle");
  const record = () => {
    setState("busy");
    onRecord(plan).then(() => setState("idle"), (error: unknown) => setState({ error: error instanceof Error ? error.message : String(error) }));
  };
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground" data-testid="calculator-record">
      {trade
        ? <span className="text-foreground">{trade.kind === "limit" ? "Ждёт лимит" : "Записано, вход по рынку"} {plainPrice(trade.entry)}</span>
        : (
          <button
            type="button" disabled={state === "busy"} onClick={record} onWheel={passWheel}
            title="Записать план в журнал по цене этой секунды. Ордер на биржу не отправляется"
            className="pointer-events-auto rounded border border-border px-1.5 hover:text-foreground disabled:opacity-50"
          >
            Записать
          </button>
        )}
      {/* a page load, like the way to the backtest */}
      <a href="/journal" className="pointer-events-auto underline-offset-2 hover:text-foreground hover:underline">Журнал</a>
      {typeof state === "object" && <span role="alert" className="w-full text-yellow-400">Не записано: {state.error}</span>}
    </div>
  );
}
