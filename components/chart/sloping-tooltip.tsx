import { useSyncExternalStore } from "react";
import type { HoverStore } from "@/lib/hints/marker-hover";
import { slopingLabel, type SlopingLine } from "@/lib/levels/sloping";

/** The pointer over a Sloping Line: where, and the line. */
export interface SlopingHover { x: number; y: number; line: SlopingLine }

/** What a 4h Sloping Line under the pointer is, and that it has shown no edge. */
export function SlopingTooltip({ store }: { store: HoverStore<SlopingHover> }) {
  const hover = useSyncExternalStore(store.subscribe, store.get, () => null);
  if (!hover) return null;
  return (
    <div
      className="pointer-events-none absolute z-20 w-max max-w-72 -translate-x-1/2 rounded border border-border bg-background/95 px-2 py-1 text-[11px] leading-4 shadow"
      style={{ left: hover.x, top: hover.y + 16 }} data-testid="sloping-tooltip"
    >
      {slopingLabel(hover.line)}
      <div className="text-muted-foreground">На истории преимущества нет</div>
    </div>
  );
}
