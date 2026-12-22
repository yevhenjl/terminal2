import type { WheelEvent } from "react";
import { SEVERITY_STYLE } from "@/lib/hints/style";
import type { Hint } from "@/lib/types";

// The card must not stop the chart from scrolling (PRD §4): the wheel goes on to the canvas under it
function passWheel(e: WheelEvent) {
  const canvas = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el instanceof HTMLCanvasElement);
  canvas?.dispatchEvent(new globalThis.WheelEvent("wheel", e.nativeEvent));
}

/**
 * Hint cards at the top left of the chart (PRD §11.1), newest first. Info and warning cards let the pointer through and
 * leave on their own; a critical one stays until it is clicked or its condition is over.
 */
export function HintToasts({ toasts, onDismiss }: { toasts: readonly Hint[]; onDismiss: (id: string) => void }) {
  return (
    <div
      className="pointer-events-none absolute left-2 top-14 z-10 flex w-88 flex-col gap-1.5" role="log" aria-label="Подсказки"
      data-testid="hint-toasts"
    >
      {toasts.map((hint) => {
        const { color, label } = SEVERITY_STYLE[hint.severity];
        const className = "flex w-full items-start gap-2 rounded-md border bg-background/75 px-2.5 py-1.5 text-left text-xs leading-4 shadow";
        const data = { "data-testid": "hint-toast", "data-rule": hint.ruleId, "data-severity": hint.severity };
        const body = (
          <>
            <span className="shrink-0 font-mono" style={{ color }} title={label}>{hint.ruleId}</span>
            <span>{hint.text}</span>
          </>
        );
        return hint.severity === "critical" ? (
          <button
            key={hint.id} type="button" onClick={() => onDismiss(hint.id)} onWheel={passWheel} title="Клик — убрать подсказку"
            className={`${className} hint-critical pointer-events-auto cursor-pointer`} style={{ borderColor: color }} {...data}
          >
            {body}
            <span className="ml-auto shrink-0 text-muted-foreground" aria-hidden>×</span>
          </button>
        ) : (
          <div key={hint.id} className={className} style={{ borderColor: color }} {...data}>{body}</div>
        );
      })}
    </div>
  );
}
