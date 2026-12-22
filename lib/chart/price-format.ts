/** Decimal places of a tickSize string/number: "0.10" → 1, "0.00001" → 5, "1" → 0, 1e-7 → 7. */
export function precisionFromTickSize(tickSize: number | string): number {
  const n = Number(tickSize);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`invalid tickSize: ${tickSize}`);
  // Read the decimal text, not the float: 0.1.toFixed(20) is "0.10000000000000000555"
  const text = (typeof tickSize === "string" ? tickSize.trim() : String(tickSize)).toLowerCase();
  const [mantissa, exponent = "0"] = text.split("e");
  const dot = mantissa.indexOf(".");
  const fraction = dot === -1 ? "" : mantissa.slice(dot + 1).replace(/0+$/, "");
  return Math.max(0, fraction.length - Number(exponent));
}

/** A price in plain digits, whatever its tickSize: 45000.1, 0.00001234. */
export const plainPrice = (price: number): string => price.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 12 });

/** lightweight-charts `priceFormat` for a symbol (PRD §5, «Отображение»). */
export function priceFormatFromTickSize(tickSize: number | string) {
  return {
    type: "price" as const,
    precision: precisionFromTickSize(tickSize),
    minMove: Number(tickSize),
  };
}
