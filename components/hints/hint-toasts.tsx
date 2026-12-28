import { SignalHistoryLine } from "@/components/signals/signal-history-line";
import { passWheel } from "@/lib/chart/pass-wheel";
import { isMarketWide } from "@/lib/hints/rules";
import { SEVERITY_STYLE } from "@/lib/hints/style";
import { btcFallHistory, num } from "@/lib/hints/texts";
import { hintSignal, type SignalHistories } from "@/lib/signals/history";
import type { Hint } from "@/lib/types";

/**
 * Hint cards at the top left of the chart (PRD §11.1), under the verdict of a Reversal Setup, newest first. Info and warning cards let the pointer through and
 * leave on their own; a critical one stays until it is clicked or its condition is over. A move (H28, H33, H34) of another
 * coin opens that coin. A fall with BTC has its stop and what such entries gave. An Impulse and a confirmed Breakout say what such Signals gave on history.
 */
export function HintToasts({ toasts, symbol, history, onDismiss, onOpen }: {
  toasts: readonly Hint[];
  /** The symbol on the chart. */
  symbol: string;
  /** What the Signals gave in the backtests; undefined while it loads. */
  history?: SignalHistories;
  onDismiss: (id: string) => void;
  onOpen: (symbol: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5" role="log" aria-label="Подсказки" data-testid="hint-toasts">
      {toasts.map((hint) => {
        const { color, label } = SEVERITY_STYLE[hint.severity];
        const className = "flex w-full items-start gap-2 rounded-md border bg-background/75 px-2.5 py-1.5 text-left text-xs leading-4 shadow";
        const data = { "data-testid": "hint-toast", "data-rule": hint.ruleId, "data-severity": hint.severity };
        const signal = hintSignal(hint.ruleId);
        const body = (
          <>
            <span className="shrink-0 font-mono" style={{ color }} title={label}>{hint.ruleId}</span>
            <span>
              {hint.text}
              {signal && history && <SignalHistoryLine history={history[signal]} className="block" />}
              {hint.ruleId === "H34" && <span className="block text-muted-foreground">Стоп {num(hint.payload.stop)}. {btcFallHistory()}</span>}
            </span>
          </>
        );
        if (isMarketWide(hint.ruleId) && hint.symbol !== symbol) {
          return (
            <button
              key={hint.id} type="button" onClick={() => onOpen(hint.symbol)} onWheel={passWheel} title={`Открыть ${hint.symbol}`}
              className={`${className} pointer-events-auto cursor-pointer`} style={{ borderColor: color }} {...data}
            >
              {body}
            </button>
          );
        }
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
