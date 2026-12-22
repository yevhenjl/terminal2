import { useSyncExternalStore } from "react";
import type { HintHoverStore } from "@/lib/hints/marker-hover";

/** Text of the hint marker under the pointer (PRD §11.1). */
export function HintMarkerTooltip({ store }: { store: HintHoverStore }) {
  const hover = useSyncExternalStore(store.subscribe, store.get, () => null);
  if (!hover) return null;
  return (
    <div
      className="pointer-events-none absolute z-20 w-max max-w-72 -translate-x-1/2 rounded border border-border bg-background/95 px-2 py-1 text-[11px] leading-4 shadow"
      style={{ left: hover.x, top: hover.y + 16 }} data-testid="hint-marker-tooltip"
    >
      {hover.hints.map((h) => <div key={h.id}>{h.ruleId} · {h.text}</div>)}
    </div>
  );
}
