// Server-side REST base (PRD App. C), with the public Binance USDⓈ-M default
export const BINANCE_REST = process.env.BINANCE_REST ?? "https://fapi.binance.com";

/**
 * Maintenance margin and leverage by position size. The documented method needs an API key, and the terminal has none: this is
 * the open address behind binance.com's own table. It is not documented and may change or go away.
 */
export const BINANCE_MARGIN_TIERS = process.env.BINANCE_MARGIN_TIERS ?? "https://www.binance.com/bapi/futures/v1/friendly/future/common/brackets";

/** Site of the daily and monthly history files (PRD §12.1). */
export const BINANCE_ARCHIVE = process.env.BINANCE_ARCHIVE ?? "https://data.binance.vision";
