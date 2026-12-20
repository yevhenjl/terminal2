"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { DEFAULTS } from "@/config/defaults";
import { formatUsdt } from "@/lib/book/bins";
import type { TapeStore } from "@/lib/tape/tape-store";
import { useTapeSnapshot } from "@/lib/tape/use-tape";
import { readTapeCollapsed, writeTapeCollapsed } from "@/lib/view-state";

// Local time of the print, to the second (chart data stays in exchange time; only labels are local, PRD §5)
const clock = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

/**
 * «Крупные сделки» (PRD §4, §8): a collapsible block 200 px high at the bottom of the right column, the last 200 prints
 * of the shown symbol at or above the threshold, newest on top: time · price · USDT, buys green and sells red.
 */
export function TradeTape({ store }: { store: TapeStore }) {
  const { rows, threshold } = useTapeSnapshot(store);
  const [collapsed, setCollapsed] = useState(readTapeCollapsed); // view state: kept across reloads
  const toggle = () => {
    setCollapsed(!collapsed);
    writeTapeCollapsed(!collapsed);
  };
  return (
    <section className={`shrink-0 border-t border-border text-xs ${collapsed ? "" : "flex h-[200px] flex-col"}`} data-testid="trade-tape" data-collapsed={collapsed ? "1" : "0"} aria-label="Крупные сделки">
      <button
        type="button" onClick={toggle} aria-expanded={!collapsed}
        className="flex w-full shrink-0 items-center gap-2 px-3 py-1 text-muted-foreground hover:text-foreground"
        data-testid="trade-tape-toggle"
        title={`Сделки от ${formatUsdt(threshold)} USDT: max(${formatUsdt(DEFAULTS.tape.minUsdt)}; ${DEFAULTS.tape.turnoverMult} × средний минутный оборот за час)`}
      >
        <span className="font-medium text-foreground">Крупные сделки</span>
        <span data-testid="trade-tape-threshold" data-threshold={Math.round(threshold)}>от {formatUsdt(threshold)}</span>
        {collapsed ? <ChevronUp className="ml-auto size-3.5" aria-hidden /> : <ChevronDown className="ml-auto size-3.5" aria-hidden />}
      </button>
      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-1 font-mono tabular-nums" data-testid="trade-tape-rows">
          {rows.length === 0 && <div className="py-2 text-center text-muted-foreground">Пока нет сделок выше порога</div>}
          {rows.map((p) => (
            <div
              key={p.id}
              className={`grid grid-cols-[auto_1fr_auto] gap-2 leading-5 ${p.side === "buy" ? "text-[#26a69a]" : "text-[#ef5350]"}`}
              data-testid="tape-row" data-side={p.side} data-usdt={Math.round(p.usdt)} data-time={p.time}
            >
              <span className="text-muted-foreground">{clock.format(p.time)}</span>
              <span className="text-right">{p.price.toFixed(p.decimals)}</span>
              <span className="w-14 text-right font-semibold">{formatUsdt(p.usdt)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
