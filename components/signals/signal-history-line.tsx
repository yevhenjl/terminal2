import { signalHistoryText, type SignalHistory } from "@/lib/signals/history";

/** «На истории: …»: what such Signals gave in the backtest, beside the Signal itself. */
export function SignalHistoryLine({ history, label = "На истории", className = "" }: { history: SignalHistory | null; label?: string; className?: string }) {
  const { text, verdict, tone, title } = signalHistoryText(history);
  return (
    <span className={`text-[11px] text-muted-foreground ${className}`} title={title} data-testid="signal-history">
      {label}: {text}<span className={tone}>{verdict}</span>
    </span>
  );
}
