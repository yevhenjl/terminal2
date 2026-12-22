"use client";

import { useEffect, useRef } from "react";
import { DASH } from "@/lib/chart/header-format";
import { baseAsset } from "@/lib/context/context-strip";
import { useContextStrip } from "@/lib/context/use-context-strip";
import { useRating } from "@/lib/stream/use-server-stream";

const tone = (value: number | null) => (value === null || value === 0 ? "text-muted-foreground" : value > 0 ? "text-emerald-500" : "text-red-500");
const pct = (value: number | null) => (value === null ? DASH : `${value > 0 ? "+" : ""}${value.toFixed(2)}%`);

/**
 * «Полоса контекста» in the header (PRD §4): β of the active symbol to BTC over 24 h, from the server's last Scalp Rating
 * recalculation, then BTC and ETH price with the 5m and 1h change (a click opens the symbol). It fills the room the rest
 * of the header leaves; an entry that does not fit whole wraps to a second, clipped line — ETH first, β last — where it
 * is also hidden from the keyboard.
 */
export function ContextStrip({ symbol, onOpen }: { symbol: string; onOpen: (symbol: string) => void }) {
  const rows = useContextStrip();
  const beta = useRating().betas[symbol];
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!strip.current || typeof IntersectionObserver === "undefined") return; // jsdom has none
    // `visibility` keeps the entry's place in the layout, so it comes back when there is room again
    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) (e.target as HTMLElement).style.visibility = e.intersectionRatio < 0.5 ? "hidden" : "";
    }, { root: strip.current, threshold: 0.5 });
    for (const button of strip.current.querySelectorAll("button")) observer.observe(button);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={strip} className="flex h-8 min-w-0 flex-1 flex-wrap justify-end gap-x-2 overflow-clip text-xs leading-4 whitespace-nowrap" data-testid="context-strip">
      {/* the first item of a line never wraps: without this empty one β would be cut, not dropped */}
      <span className="h-8 w-0" aria-hidden />
      <div
        className="h-8 font-mono tabular-nums text-muted-foreground"
        title={beta === undefined
          ? `β ${symbol} к BTC неизвестна: считается только для монет вселенной скринера (оборот ≥ 20M USDT, листинг ≥ 3 дней, без стейблкоинов и TradFi) после прогрева`
          : `β ${symbol} к BTC за 24 ч (288 свечей 5m): на 1% движения BTC монета в среднем проходит ${beta.toFixed(2)}%`}
        data-testid="context-beta"
      >
        <span className="block font-sans">β</span> {beta === undefined ? DASH : beta.toFixed(2)}
      </div>
      {rows.map((r) => (
        <button
          key={r.symbol} type="button" onClick={() => onOpen(r.symbol)}
          className="h-8 rounded px-1 text-left font-mono tabular-nums hover:bg-muted"
          title={`${r.symbol}: изменение за 5 мин и за 1 ч. Клик — открыть на графике`}
          data-testid={`context-${r.symbol}`}
        >
          <span className="block">
            <span className="font-sans font-medium text-foreground">{baseAsset(r.symbol)}</span>{" "}
            <span data-testid="context-price">{r.price ?? DASH}</span>
          </span>
          <span className="block text-[11px]">
            <span className={tone(r.change5mPct)} data-testid="context-5m">{pct(r.change5mPct)}</span>{" "}
            <span className={tone(r.change1hPct)} data-testid="context-1h">{pct(r.change1hPct)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
