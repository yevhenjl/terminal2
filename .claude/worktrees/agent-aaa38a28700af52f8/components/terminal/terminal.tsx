"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CandleChart } from "@/components/chart/candle-chart";
import { StaleFrame } from "@/components/chart/stale-frame";
import { AssetList } from "@/components/terminal/asset-list";
import { RestBanner } from "@/components/terminal/rest-banner";
import { TopBar } from "@/components/terminal/top-bar";
import { DEFAULTS } from "@/config/defaults";
import type { FeedStatus } from "@/lib/chart/candle-feed";
import { isEditableTarget, tfForHotkey } from "@/lib/chart/hotkeys";
import { isStale } from "@/lib/chart/stale";
import { useLiveTicker } from "@/lib/chart/use-live-ticker";
import { useBrowserClock, useHealth } from "@/lib/health/use-health";
import type { Candle, TF } from "@/lib/types";

// The symbol comes from the asset list, the timeframe from its switcher (neither is persisted until ticket 06)
const DEFAULT_SYMBOL = "BTCUSDT";

// Layout shell of PRD §4: top bar 48 px, main chart area, right column 320 px
export function Terminal() {
  const [symbol, setSymbol] = useState(DEFAULT_SYMBOL);
  const [status, setStatus] = useState<FeedStatus>("connecting");
  const [lastCandle, setLastCandle] = useState<Candle | null>(null);
  const [tf, setTf] = useState<TF>(DEFAULTS.chart.defaultTf);
  const ticker = useLiveTicker(symbol);
  // The header shows the last candle's price: forget the old symbol's while the new one loads
  const openSymbol = (next: string) => {
    if (next === symbol) return;
    setSymbol(next);
    setLastCandle(null);
  };
  const health = useHealth();
  const browserClock = useBrowserClock();

  // Arrival time of the last kline event; a ref, so the ~4 events a second do not re-render the page
  const lastDataAt = useRef(0);
  const [stale, setStale] = useState(false);
  const markData = useCallback((at: number) => { lastDataAt.current = at; }, []);
  useEffect(() => {
    lastDataAt.current = Date.now(); // no data yet counts from the page load
    const timer = setInterval(() => setStale(isStale(Date.now(), lastDataAt.current)), 500);
    return () => clearInterval(timer);
  }, []);

  // Hotkeys 1–4 pick the timeframe (PRD §4)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const next = tfForHotkey({
        key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, targetIsEditable: isEditableTarget(e.target),
      });
      if (next) setTf(next);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const clockOffset = browserClock?.warning ? browserClock.offsetMs : health?.clock.warning ? health.clock.offsetMs : null;

  return (
    <div className="flex h-screen min-h-0 w-full flex-col overflow-hidden">
      <TopBar
        symbol={symbol} tf={tf} onTfChange={setTf} ticker={ticker} lastPrice={lastCandle?.c ?? null}
        status={status} clockOffsetMs={browserClock?.offsetMs ?? 0} clockWarningMs={clockOffset}
      />
      {health && <RestBanner status={health.rest.status} retryAfterSec={health.rest.retryAfterSec} />}
      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1" data-testid="main-chart" aria-label="График">
          <CandleChart
            symbol={symbol} tf={tf} ticker={ticker} clockOffsetMs={browserClock?.offsetMs ?? 0} onStatus={setStatus} onLastCandle={setLastCandle} onData={markData}
          />
          <StaleFrame stale={stale} />
        </main>
        <aside
          className="w-80 shrink-0 border-l border-border"
          data-testid="right-column"
          aria-label="Активы"
        >
          <AssetList activeSymbol={symbol} onSelect={openSymbol} />
        </aside>
      </div>
    </div>
  );
}
