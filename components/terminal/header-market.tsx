"use client";

import { formatFundingCountdown } from "@/lib/chart/countdown";
import { DASH, formatChange24h, formatFunding8h } from "@/lib/chart/header-format";
import type { LiveTicker } from "@/lib/chart/live-ticker";
import { useTickerSnapshot } from "@/lib/chart/use-live-ticker";
import { useNow } from "@/lib/chart/use-now";

export interface HeaderMarketProps {
  ticker: LiveTicker;
  /** Close of the newest kline, shown until the first trade arrives. */
  fallbackPrice: number | null;
  /** Exchange clock minus ours, ms. */
  clockOffsetMs?: number;
}

const tone = (value: number | null) => (value === null || value === 0 ? "" : value > 0 ? "text-emerald-500" : "text-red-500");

/** Last price (aggTrade), 24h change, mark price and funding with the timer to the next charge (PRD §4 header). */
export function HeaderMarket({ ticker, fallbackPrice, clockOffsetMs = 0 }: HeaderMarketProps) {
  const t = useTickerSnapshot(ticker);
  const price = t.lastPrice ?? fallbackPrice;

  const now = useNow(1000);
  const untilFunding = t.nextFundingTime === null || now === 0 ? null : t.nextFundingTime - (now + clockOffsetMs);

  return (
    <>
      <div className="font-mono text-xs leading-4 tabular-nums">
        <div className="text-sm leading-4" data-testid="last-price">{price === null ? DASH : price}</div>
        <div className={tone(t.changePct24h)} data-testid="change-24h" title="Изменение за 24 ч">{formatChange24h(t.changePct24h)}</div>
      </div>
      <div className="text-xs leading-4 text-muted-foreground" title="Mark price">
        <div>Mark</div>
        <div className="font-mono text-[11px] tabular-nums text-foreground" data-testid="mark-price">{t.markPrice ?? DASH}</div>
      </div>
      <div className="text-xs leading-4 text-muted-foreground" title="Funding, приведённый к 8 ч, и время до списания">
        <div>Funding</div>
        <div className="font-mono text-[11px] tabular-nums">
          <span className={tone(t.funding8h)} data-testid="funding">{formatFunding8h(t.funding8h)}</span>{" "}
          <span data-testid="funding-timer">{untilFunding === null ? DASH : formatFundingCountdown(untilFunding)}</span>
        </div>
      </div>
    </>
  );
}
