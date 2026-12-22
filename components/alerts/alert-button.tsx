import { Bell } from "lucide-react";
import type { UseAlerts } from "@/lib/alerts/use-alerts";
import { plainPrice } from "@/lib/chart/price-format";

export interface AlertButtonProps {
  price: number;
  /** What stands at that price, when the button is alone on the chart. */
  label?: string;
  alerts: UseAlerts;
  /** `at`: `timeStamp` of the click. */
  onCreated: (at: number) => void;
  className?: string;
  testId: string;
}

/**
 * «Алерт» at a level of the chart (PRD §13.4): one click creates a Price Alert there with the default conditions. Nothing
 * once the price is taken.
 */
export function AlertButton({ price, label, alerts, onCreated, className = "", testId }: AlertButtonProps) {
  if (alerts.taken.has(price)) return null;
  return (
    <button
      type="button" onClick={(e) => { alerts.create(price); onCreated(e.timeStamp); }} data-testid={testId} data-price={price}
      className={`flex items-center gap-1 whitespace-nowrap rounded border border-border bg-background px-1.5 py-0.5 text-[11px] leading-4 shadow hover:bg-accent ${className}`}
    >
      <Bell className="size-3" aria-hidden /> Алерт · {label && `${label} · `}{plainPrice(price)}
    </button>
  );
}
