// Server-side REST base (PRD App. C), with the public Binance USDⓈ-M default
export const BINANCE_REST = process.env.BINANCE_REST ?? "https://fapi.binance.com";

/** Site of the daily and monthly history files (PRD §12.1). */
export const BINANCE_ARCHIVE = process.env.BINANCE_ARCHIVE ?? "https://data.binance.vision";
