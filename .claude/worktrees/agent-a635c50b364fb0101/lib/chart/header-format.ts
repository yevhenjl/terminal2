export const DASH = "—";

function signed(value: number, digits: number): string {
  const text = value.toFixed(digits);
  return value > 0 && Number(text) > 0 ? `+${text}` : text;
}

/** 24h price change; Binance sends it in percent already. */
export const formatChange24h = (pct: number | null): string => (pct === null ? DASH : `${signed(pct, 2)}%`);

/** Funding rate normalised to 8 h (a fraction: 0.0001 is 0.01%), shown as a percent. */
export const formatFunding8h = (rate8h: number | null): string => (rate8h === null ? DASH : `${signed(rate8h * 100, 4)}%`);
