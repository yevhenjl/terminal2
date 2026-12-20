"use client";

import { useImbalance } from "@/lib/book/imbalance-store";

const fmt = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}`;

// «Дисбаланс стакана» in the top bar (PRD §6): I = (B − A) / (B + A) within ±0.5% and ±1% of mid, −1 sellers … +1 buyers
export function BookImbalance({ symbol }: { symbol: string }) {
  const readout = useImbalance();
  if (!readout || readout.symbol !== symbol) return null;
  return (
    <span
      className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="book-imbalance"
      title="Дисбаланс стакана (B − A) / (B + A): +1 давят покупатели, −1 давят продавцы"
    >
      Дисбаланс
      {readout.bands.map((b) => (
        <span
          key={b.pct} data-testid={`book-imbalance-${b.pct}`} data-value={b.value ?? ""}
          title={b.partial ? `Стакан источника не покрывает всю полосу ±${b.pct}%: значение по известной части` : undefined}
        >
          ±{b.pct}%{" "}
          <span className={b.value === null ? "" : b.value > 0 ? "text-[#26a69a]" : b.value < 0 ? "text-[#ef5350]" : ""}>
            {b.value === null ? "—" : `${b.partial ? "≈" : ""}${fmt(b.value)}`}
          </span>
        </span>
      ))}
    </span>
  );
}
