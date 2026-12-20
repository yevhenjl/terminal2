"use client";

import { DASH } from "@/lib/chart/header-format";
import { baseAsset } from "@/lib/context/context-strip";
import { useContextStrip } from "@/lib/context/use-context-strip";

const tone = (value: number | null) => (value === null || value === 0 ? "text-muted-foreground" : value > 0 ? "text-emerald-500" : "text-red-500");
const pct = (value: number | null) => (value === null ? DASH : `${value > 0 ? "+" : ""}${value.toFixed(2)}%`);

/** «Полоса контекста» in the header (PRD §4): BTC and ETH price with the 5m and 1h change; a click opens the symbol. */
export function ContextStrip({ onOpen }: { onOpen: (symbol: string) => void }) {
  const rows = useContextStrip();
  return (
    <div className="flex items-center gap-3 text-xs" data-testid="context-strip">
      {rows.map((r) => (
        <button
          key={r.symbol} type="button" onClick={() => onOpen(r.symbol)}
          className="flex items-center gap-1 rounded px-1 font-mono tabular-nums hover:bg-muted"
          title={`${r.symbol}: изменение за 5 мин и за 1 ч. Клик — открыть на графике`}
          data-testid={`context-${r.symbol}`}
        >
          <span className="font-sans font-medium text-foreground">{baseAsset(r.symbol)}</span>
          <span data-testid="context-price">{r.price ?? DASH}</span>
          <span className={tone(r.change5mPct)} data-testid="context-5m">{pct(r.change5mPct)}</span>
          <span className={tone(r.change1hPct)} data-testid="context-1h">{pct(r.change1hPct)}</span>
        </button>
      ))}
    </div>
  );
}
