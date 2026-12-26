import { useSyncExternalStore } from "react";
import type { HoverStore } from "@/lib/hints/marker-hover";

/** The pointer over a line that only marks a place: where, and what the line is. */
export interface LineHover { x: number; y: number; label: string }

/** What the Sloping Line, the level of an Impulse's pullback or of «Структура» under the pointer is, and that it has shown no edge. */
export function LineTooltip({ store }: { store: HoverStore<LineHover> }) {
  const hover = useSyncExternalStore(store.subscribe, store.get, () => null);
  if (!hover) return null;
  return (
    <div
      className="pointer-events-none absolute z-20 w-max max-w-72 -translate-x-1/2 rounded border border-border bg-background/95 px-2 py-1 text-[11px] leading-4 shadow"
      style={{ left: hover.x, top: hover.y + 16 }} data-testid="line-tooltip"
    >
      {hover.label}
      <div className="text-muted-foreground">На истории преимущества нет</div>
    </div>
  );
}
