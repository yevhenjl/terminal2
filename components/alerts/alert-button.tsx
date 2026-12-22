import { Bell } from "lucide-react";
import type { UseAlerts } from "@/lib/alerts/use-alerts";
import { plainPrice } from "@/lib/chart/price-format";

export interface AlertButtonProps {
  price: number;
  /** What stands at that price, when the button is alone on the chart. */
  label?: string;
  alerts: UseAlerts;
  onCreated: () => void;
  className?: string;
  testId: string;
}

/** «Алерт» at a level of the chart (PRD §13.4): one click creates a Price Alert there with the default conditions. */
export function AlertButton({ price, label, alerts, onCreated, className = "", testId }: AlertButtonProps) {
  // a second one at the same price would only fire twice
  if (alerts.items.some((a) => a.price === price)) {
    return <div className={`w-fit text-muted-foreground ${className}`} data-testid={`${testId}-set`}>Алерт {plainPrice(price)} стоит</div>;
  }
  return (
    <button
      type="button" onClick={() => { alerts.create(price); onCreated(); }} data-testid={testId} data-price={price}
      className={`flex items-center gap-1 whitespace-nowrap rounded border border-border bg-background px-1.5 py-0.5 text-[11px] leading-4 shadow hover:bg-accent ${className}`}
    >
      <Bell className="size-3" aria-hidden /> Алерт · {label && `${label} · `}{plainPrice(price)}
    </button>
  );
}
