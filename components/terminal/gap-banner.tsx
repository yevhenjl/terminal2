"use client";

import { useState } from "react";
import { DEFAULTS } from "@/config/defaults";

const { minMin, showMin } = DEFAULTS.screener.gapNotice;
const MIN_MS = 60_000;
const times = new Intl.PluralRules("ru-RU");
const time = (ms: number) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", hour12: false });

/** Says that the server had no prices for a while (the computer slept, the stream was down), until closed or `showMin` later. */
export function GapBanner({ gaps, now }: { gaps: readonly { from: number; to: number }[]; now: number }) {
  const [closed, setClosed] = useState(0);
  const recent = gaps.filter(({ from, to }) => to - from >= minMin * MIN_MS && now - to < showMin * MIN_MS && to > closed);
  const last = recent.at(-1);
  if (!last) return null;
  const minutes = Math.round(recent.reduce((sum, { from, to }) => sum + to - from, 0) / MIN_MS);
  return (
    <div role="status" className="flex shrink-0 items-center justify-center gap-3 bg-yellow-500/15 px-4 py-1 text-center text-xs text-yellow-500" data-testid="gap-banner">
      <span>
        Цен не было {recent.length === 1 ? `с ${time(last.from)} до ${time(last.to)}` : `${recent.length} ${times.select(recent.length) === "few" ? "раза" : "раз"} с ${time(recent[0].from)} до ${time(last.to)}`} ({minutes} мин).
        Сигналов за это время нет, а списки до {time(last.to + showMin * MIN_MS)} могут быть неполными
      </span>
      <button type="button" onClick={() => setClosed(last.to)} className="hover:text-foreground" aria-label="Закрыть">✕</button>
    </div>
  );
}
