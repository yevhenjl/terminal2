"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CandleChart } from "@/components/chart/candle-chart";
import { StaleFrame } from "@/components/chart/stale-frame";
import { RestBanner } from "@/components/terminal/rest-banner";
import { TopBar } from "@/components/terminal/top-bar";
import { DEFAULTS } from "@/config/defaults";
import type { FeedStatus } from "@/lib/chart/candle-feed";
import { isEditableTarget, tfForHotkey } from "@/lib/chart/hotkeys";
import { isStale } from "@/lib/chart/stale";
import { useLiveTicker } from "@/lib/chart/use-live-ticker";
import { useBrowserClock, useHealth } from "@/lib/health/use-health";
import type { Candle, TF } from "@/lib/types";

// One fixed symbol until the asset list arrives; the timeframe is switchable (not persisted until ticket 06)
const SYMBOL = "BTCUSDT";

// Layout shell of PRD §4: top bar 48 px, main chart area, right column 320 px
export function Terminal() {
  const [status, setStatus] = useState<FeedStatus>("connecting");
  const [lastCandle, setLastCandle] = useState<Candle | null>(null);
  const [tf, setTf] = useState<TF>(DEFAULTS.chart.defaultTf);
  const ticker = useLiveTicker(SYMBOL);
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
        symbol={SYMBOL} tf={tf} onTfChange={setTf} ticker={ticker} lastPrice={lastCandle?.c ?? null}
        status={status} clockOffsetMs={browserClock?.offsetMs ?? 0} clockWarningMs={clockOffset}
      />
      {health && <RestBanner status={health.rest.status} retryAfterSec={health.rest.retryAfterSec} />}
      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1" data-testid="main-chart" aria-label="График">
          <CandleChart
            symbol={SYMBOL} tf={tf} ticker={ticker} clockOffsetMs={browserClock?.offsetMs ?? 0} onStatus={setStatus} onLastCandle={setLastCandle} onData={markData}
          />
          <StaleFrame stale={stale} />
        </main>
        <aside
          className="w-80 shrink-0 border-l border-border p-3 text-sm text-muted-foreground"
          data-testid="right-column"
          aria-label="Активы"
        >
          Список активов появится позже
        </aside>
      </div>
    </div>
  );
}
